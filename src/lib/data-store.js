import { existsSync, readFileSync } from "node:fs";
import mysql from "mysql2/promise";

export function createEmptyStore() {
  return {
    users: [],
    tasks: [],
    sessions: [],
  };
}

function normalizeStore(data) {
  return {
    users: Array.isArray(data?.users) ? data.users : [],
    tasks: Array.isArray(data?.tasks) ? data.tasks : [],
    sessions: Array.isArray(data?.sessions) ? data.sessions : [],
  };
}

function quoteIdentifier(identifier) {
  return `\`${String(identifier).replaceAll("`", "``")}\``;
}

function isSqliteFile(pathname) {
  if (!pathname || !existsSync(pathname)) {
    return false;
  }

  try {
    const header = readFileSync(pathname).subarray(0, 16).toString("utf8");
    return header === "SQLite format 3\u0000";
  } catch {
    return false;
  }
}

async function loadLegacySqliteSnapshot(pathname) {
  const { DatabaseSync } = await import("node:sqlite");
  const database = new DatabaseSync(pathname, { readonly: true });

  try {
    return normalizeStore({
      users: database
        .prepare(
          `SELECT
             id,
             username,
             password_hash AS passwordHash,
             created_at AS createdAt
           FROM users
           ORDER BY created_at ASC`,
        )
        .all(),
      tasks: database
        .prepare(
          `SELECT
             id,
             user_id AS userId,
             title,
             description,
             status,
             priority,
             due_date AS dueDate,
             created_at AS createdAt,
             updated_at AS updatedAt
           FROM tasks
           ORDER BY updated_at DESC`,
        )
        .all(),
      sessions: database
        .prepare(
          `SELECT
             id,
             user_id AS userId,
             created_at AS createdAt,
             expires_at AS expiresAt
           FROM sessions
           ORDER BY created_at DESC`,
        )
        .all(),
    });
  } finally {
    database.close();
  }
}

export class DataStore {
  #config;

  #pool = null;

  #writeQueue = Promise.resolve();

  constructor(config) {
    this.#config = {
      host: config.host,
      port: Number(config.port),
      user: config.user,
      password: config.password ?? "",
      databaseName: config.databaseName,
      legacySqlitePath: config.legacySqlitePath ?? "",
    };
  }

  async ensure() {
    if (this.#pool) {
      return;
    }

    const bootstrap = await mysql.createConnection({
      host: this.#config.host,
      port: this.#config.port,
      user: this.#config.user,
      password: this.#config.password,
    });

    try {
      await bootstrap.query(
        `CREATE DATABASE IF NOT EXISTS ${quoteIdentifier(this.#config.databaseName)}
         CHARACTER SET utf8mb4
         COLLATE utf8mb4_general_ci`,
      );
    } finally {
      await bootstrap.end();
    }

    this.#pool = mysql.createPool({
      host: this.#config.host,
      port: this.#config.port,
      user: this.#config.user,
      password: this.#config.password,
      database: this.#config.databaseName,
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
      namedPlaceholders: false,
    });

    await this.#pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(36) PRIMARY KEY,
        username VARCHAR(24) NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        created_at VARCHAR(30) NOT NULL
      )
    `);

    await this.#pool.query(`
      CREATE TABLE IF NOT EXISTS tasks (
        id VARCHAR(36) PRIMARY KEY,
        user_id VARCHAR(36) NOT NULL,
        title VARCHAR(120) NOT NULL,
        description TEXT NOT NULL,
        status ENUM('todo', 'doing', 'done') NOT NULL,
        priority ENUM('low', 'medium', 'high') NOT NULL,
        due_date DATE NULL,
        created_at VARCHAR(30) NOT NULL,
        updated_at VARCHAR(30) NOT NULL,
        CONSTRAINT fk_tasks_user
          FOREIGN KEY (user_id) REFERENCES users(id)
          ON DELETE CASCADE
      )
    `);

    await this.#pool.query(`
      CREATE TABLE IF NOT EXISTS sessions (
        id VARCHAR(36) PRIMARY KEY,
        user_id VARCHAR(36) NOT NULL,
        created_at VARCHAR(30) NOT NULL,
        expires_at VARCHAR(30) NOT NULL,
        CONSTRAINT fk_sessions_user
          FOREIGN KEY (user_id) REFERENCES users(id)
          ON DELETE CASCADE
      )
    `);

    await this.#importLegacySqliteIfNeeded();
  }

  async #loadStore() {
    const [users] = await this.#pool.query(
      `SELECT
         id,
         username,
         password_hash AS passwordHash,
         created_at AS createdAt
       FROM users
       ORDER BY created_at ASC`,
    );

    const [tasks] = await this.#pool.query(
      `SELECT
         id,
         user_id AS userId,
         title,
         description,
         status,
         priority,
         COALESCE(DATE_FORMAT(due_date, '%Y-%m-%d'), '') AS dueDate,
         created_at AS createdAt,
         updated_at AS updatedAt
       FROM tasks
       ORDER BY updated_at DESC`,
    );

    const [sessions] = await this.#pool.query(
      `SELECT
         id,
         user_id AS userId,
         created_at AS createdAt,
         expires_at AS expiresAt
       FROM sessions
       ORDER BY created_at DESC`,
    );

    return normalizeStore({ users, tasks, sessions });
  }

  async #replaceAllData(data) {
    const normalized = normalizeStore(data);
    const connection = await this.#pool.getConnection();

    try {
      await connection.beginTransaction();
      await connection.query("DELETE FROM sessions");
      await connection.query("DELETE FROM tasks");
      await connection.query("DELETE FROM users");

      for (const user of normalized.users) {
        await connection.execute(
          `INSERT INTO users (id, username, password_hash, created_at)
           VALUES (?, ?, ?, ?)`,
          [user.id, user.username, user.passwordHash, user.createdAt],
        );
      }

      for (const task of normalized.tasks) {
        await connection.execute(
          `INSERT INTO tasks (
             id,
             user_id,
             title,
             description,
             status,
             priority,
             due_date,
             created_at,
             updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            task.id,
            task.userId,
            task.title,
            task.description ?? "",
            task.status,
            task.priority,
            task.dueDate || null,
            task.createdAt,
            task.updatedAt,
          ],
        );
      }

      for (const session of normalized.sessions) {
        await connection.execute(
          `INSERT INTO sessions (id, user_id, created_at, expires_at)
           VALUES (?, ?, ?, ?)`,
          [
            session.id,
            session.userId,
            session.createdAt,
            session.expiresAt,
          ],
        );
      }

      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async #importLegacySqliteIfNeeded() {
    const [[counts]] = await this.#pool.query(
      `SELECT
         (SELECT COUNT(*) FROM users) AS usersCount,
         (SELECT COUNT(*) FROM tasks) AS tasksCount,
         (SELECT COUNT(*) FROM sessions) AS sessionsCount`,
    );

    if (counts.usersCount || counts.tasksCount || counts.sessionsCount) {
      return;
    }

    if (!isSqliteFile(this.#config.legacySqlitePath)) {
      return;
    }

    const snapshot = await loadLegacySqliteSnapshot(this.#config.legacySqlitePath);
    await this.#replaceAllData(snapshot);
  }

  async read() {
    await this.ensure();
    return this.#loadStore();
  }

  async ping() {
    await this.ensure();
    await this.#pool.query("SELECT 1");
  }

  async write(data) {
    await this.ensure();
    await this.#replaceAllData(data);
  }

  async close() {
    if (!this.#pool) {
      return;
    }

    const pool = this.#pool;
    this.#pool = null;
    await pool.end();
  }

  async update(mutator) {
    const nextWrite = this.#writeQueue.then(async () => {
      const data = await this.read();
      const result = await mutator(data);
      await this.write(data);
      return result;
    });

    this.#writeQueue = nextWrite.catch(() => undefined);
    return nextWrite;
  }
}
