import http from "node:http";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { DataStore } from "./lib/data-store.js";
import { createId, hashPassword, verifyPassword } from "./lib/security.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "..");

const DEFAULT_PUBLIC_DIR = path.join(projectRoot, "public");
const DEFAULT_LEGACY_SQLITE_PATH = path.join(projectRoot, "data", "task-harbor.db");
const NODE_ENV = process.env.NODE_ENV ?? "development";
const DEFAULT_DB_HOST = "127.0.0.1";
const DEFAULT_DB_PORT = 3306;
const DEFAULT_DB_USER = "root";
const DEFAULT_DB_PASSWORD = "";
const DEFAULT_DB_NAME = "task_harbor";

const SESSION_COOKIE = "taskharbor_session";
const SESSION_DURATION_MS = 1000 * 60 * 60 * 24 * 7;
const MAX_BODY_SIZE = 1024 * 1024;

const VALID_STATUSES = new Set(["todo", "doing", "done"]);
const VALID_PRIORITIES = new Set(["low", "medium", "high"]);

const CONTENT_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "application/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".ico", "image/x-icon"],
]);

function readCliOption(name) {
  const prefix = `--${name}=`;
  const match = process.argv.find((argument) => argument.startsWith(prefix));
  return match ? match.slice(prefix.length) : undefined;
}

function createHttpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function sendJson(response, statusCode, payload, extraHeaders = {}) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  response.end(JSON.stringify(payload));
}

function sendNoContent(response, extraHeaders = {}) {
  response.writeHead(204, extraHeaders);
  response.end();
}

function parseCookies(rawCookie = "") {
  return rawCookie
    .split(";")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .reduce((cookies, entry) => {
      const separatorIndex = entry.indexOf("=");
      const key = separatorIndex >= 0 ? entry.slice(0, separatorIndex) : entry;
      const value =
        separatorIndex >= 0 ? entry.slice(separatorIndex + 1) : "";
      cookies[key] = decodeURIComponent(value);
      return cookies;
    }, {});
}

function serializeCookie(name, value, options = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`];

  if (options.httpOnly !== false) {
    parts.push("HttpOnly");
  }

  parts.push(`Path=${options.path ?? "/"}`);
  parts.push(`SameSite=${options.sameSite ?? "Lax"}`);

  if (options.maxAge !== undefined) {
    parts.push(`Max-Age=${options.maxAge}`);
  }

  if (options.secure) {
    parts.push("Secure");
  }

  return parts.join("; ");
}

function parseDatabaseUrl(value) {
  if (!value) {
    return null;
  }

  const url = new URL(value);
  const supportedProtocols = new Set(["mysql:", "mariadb:"]);

  if (!supportedProtocols.has(url.protocol)) {
    throw new Error("DB_URL o MYSQL_URL debe usar el protocolo mysql:// o mariadb://");
  }

  return {
    host: url.hostname || DEFAULT_DB_HOST,
    port: Number(url.port || DEFAULT_DB_PORT),
    user: decodeURIComponent(url.username || DEFAULT_DB_USER),
    password: decodeURIComponent(url.password || DEFAULT_DB_PASSWORD),
    databaseName: url.pathname.replace(/^\//, "") || DEFAULT_DB_NAME,
  };
}

function resolveDatabaseConfig(options = {}) {
  const databaseUrl =
    options.dbUrl ??
    process.env.DB_URL ??
    process.env.DATABASE_URL ??
    process.env.MYSQL_URL ??
    null;
  const parsedUrlConfig = parseDatabaseUrl(databaseUrl);

  return {
    host:
      options.dbHost ??
      parsedUrlConfig?.host ??
      process.env.DB_HOST ??
      process.env.MYSQLHOST ??
      DEFAULT_DB_HOST,
    port: Number(
      options.dbPort ??
        parsedUrlConfig?.port ??
        process.env.DB_PORT ??
        process.env.MYSQLPORT ??
        DEFAULT_DB_PORT,
    ),
    user:
      options.dbUser ??
      parsedUrlConfig?.user ??
      process.env.DB_USER ??
      process.env.MYSQLUSER ??
      DEFAULT_DB_USER,
    password:
      options.dbPassword ??
      parsedUrlConfig?.password ??
      process.env.DB_PASSWORD ??
      process.env.MYSQLPASSWORD ??
      DEFAULT_DB_PASSWORD,
    databaseName:
      options.databaseName ??
      parsedUrlConfig?.databaseName ??
      process.env.DB_NAME ??
      process.env.MYSQLDATABASE ??
      DEFAULT_DB_NAME,
  };
}

function buildStoreConfig(options = {}) {
  const databaseConfig = resolveDatabaseConfig(options);

  return {
    host: databaseConfig.host,
    port: databaseConfig.port,
    user: databaseConfig.user,
    password: databaseConfig.password,
    databaseName: databaseConfig.databaseName,
    legacySqlitePath:
      options.legacySqlitePath ?? DEFAULT_LEGACY_SQLITE_PATH,
  };
}

function getRequestProtocol(request) {
  const forwardedProtocol = request.headers["x-forwarded-proto"];

  if (typeof forwardedProtocol === "string" && forwardedProtocol.trim()) {
    return forwardedProtocol.split(",", 1)[0].trim().toLowerCase();
  }

  return request.socket.encrypted ? "https" : "http";
}

function shouldUseSecureCookies(request) {
  return NODE_ENV === "production" || getRequestProtocol(request) === "https";
}

function sanitizeUser(user) {
  return {
    id: user.id,
    username: user.username,
    createdAt: user.createdAt,
  };
}

function cleanupSessions(data) {
  const now = Date.now();
  const validUserIds = new Set(data.users.map((user) => user.id));
  data.sessions = data.sessions.filter((session) => {
    const expiresAt = new Date(session.expiresAt).getTime();
    return expiresAt > now && validUserIds.has(session.userId);
  });
}

function buildSession(userId) {
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS).toISOString();
  return {
    id: createId(),
    userId,
    createdAt: new Date().toISOString(),
    expiresAt,
  };
}

async function readJsonBody(request) {
  const chunks = [];
  let totalLength = 0;

  for await (const chunk of request) {
    totalLength += chunk.length;

    if (totalLength > MAX_BODY_SIZE) {
      throw createHttpError(413, "La solicitud es demasiado grande.");
    }

    chunks.push(chunk);
  }

  if (chunks.length === 0) {
    return {};
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw createHttpError(400, "No pude leer el JSON enviado.");
  }
}

function normalizeUsername(value) {
  return String(value ?? "").trim();
}

function validateCredentials(username, password) {
  if (!/^[A-Za-z0-9_-]{3,24}$/.test(username)) {
    throw createHttpError(
      400,
      "El usuario debe tener entre 3 y 24 caracteres y usar solo letras, numeros, guiones o guion bajo.",
    );
  }

  if (typeof password !== "string" || password.length < 6 || password.length > 64) {
    throw createHttpError(
      400,
      "La contrasena debe tener entre 6 y 64 caracteres.",
    );
  }
}

function validateTaskPayload(payload, { partial = false } = {}) {
  const updates = {};

  if (!partial || payload.title !== undefined) {
    const title = String(payload.title ?? "").trim();

    if (!title || title.length > 120) {
      throw createHttpError(
        400,
        "El titulo es obligatorio y debe tener maximo 120 caracteres.",
      );
    }

    updates.title = title;
  }

  if (!partial || payload.description !== undefined) {
    const description = String(payload.description ?? "").trim();

    if (description.length > 800) {
      throw createHttpError(400, "La descripcion no puede superar 800 caracteres.");
    }

    updates.description = description;
  }

  if (!partial || payload.status !== undefined) {
    const status = String(payload.status ?? "todo");

    if (!VALID_STATUSES.has(status)) {
      throw createHttpError(400, "El estado no es valido.");
    }

    updates.status = status;
  }

  if (!partial || payload.priority !== undefined) {
    const priority = String(payload.priority ?? "medium");

    if (!VALID_PRIORITIES.has(priority)) {
      throw createHttpError(400, "La prioridad no es valida.");
    }

    updates.priority = priority;
  }

  if (!partial || payload.dueDate !== undefined) {
    const dueDate = String(payload.dueDate ?? "").trim();

    if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
      throw createHttpError(400, "La fecha limite debe usar el formato YYYY-MM-DD.");
    }

    updates.dueDate = dueDate;
  }

  return updates;
}

async function getSessionContext(request, store) {
  const cookies = parseCookies(request.headers.cookie);
  const sessionId = cookies[SESSION_COOKIE];

  if (!sessionId) {
    return null;
  }

  const data = await store.read();
  const session = data.sessions.find((entry) => entry.id === sessionId);

  if (!session) {
    return null;
  }

  if (new Date(session.expiresAt).getTime() <= Date.now()) {
    return null;
  }

  const user = data.users.find((entry) => entry.id === session.userId);

  if (!user) {
    return null;
  }

  return {
    session,
    user: sanitizeUser(user),
  };
}

async function requireUser(request, response, store) {
  const sessionContext = await getSessionContext(request, store);

  if (!sessionContext) {
    sendJson(response, 401, { error: "Necesitas iniciar sesion para continuar." });
    return null;
  }

  return sessionContext.user;
}

async function handleRegister(request, response, store) {
  const payload = await readJsonBody(request);
  const username = normalizeUsername(payload.username);
  const password = String(payload.password ?? "");

  validateCredentials(username, password);

  const result = await store.update((data) => {
    cleanupSessions(data);

    const exists = data.users.some(
      (user) => user.username.toLowerCase() === username.toLowerCase(),
    );

    if (exists) {
      throw createHttpError(409, "Ese usuario ya existe.");
    }

    const user = {
      id: createId(),
      username,
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
    };

    const session = buildSession(user.id);

    data.users.push(user);
    data.sessions.push(session);

    return {
      user: sanitizeUser(user),
      sessionId: session.id,
    };
  });

  const cookie = serializeCookie(SESSION_COOKIE, result.sessionId, {
    maxAge: SESSION_DURATION_MS / 1000,
    secure: shouldUseSecureCookies(request),
  });

  sendJson(response, 201, { user: result.user }, { "Set-Cookie": cookie });
}

async function handleLogin(request, response, store) {
  const payload = await readJsonBody(request);
  const username = normalizeUsername(payload.username);
  const password = String(payload.password ?? "");

  validateCredentials(username, password);

  const result = await store.update((data) => {
    cleanupSessions(data);

    const user = data.users.find(
      (entry) => entry.username.toLowerCase() === username.toLowerCase(),
    );

    if (!user || !verifyPassword(password, user.passwordHash)) {
      throw createHttpError(401, "Usuario o contrasena incorrectos.");
    }

    data.sessions = data.sessions.filter((session) => session.userId !== user.id);

    const session = buildSession(user.id);
    data.sessions.push(session);

    return {
      user: sanitizeUser(user),
      sessionId: session.id,
    };
  });

  const cookie = serializeCookie(SESSION_COOKIE, result.sessionId, {
    maxAge: SESSION_DURATION_MS / 1000,
    secure: shouldUseSecureCookies(request),
  });

  sendJson(response, 200, { user: result.user }, { "Set-Cookie": cookie });
}

async function handleLogout(request, response, store) {
  const cookies = parseCookies(request.headers.cookie);
  const sessionId = cookies[SESSION_COOKIE];

  if (sessionId) {
    await store.update((data) => {
      cleanupSessions(data);
      data.sessions = data.sessions.filter((session) => session.id !== sessionId);
    });
  }

  sendNoContent(response, {
    "Set-Cookie": serializeCookie(SESSION_COOKIE, "", {
      maxAge: 0,
      secure: shouldUseSecureCookies(request),
    }),
  });
}

async function handleSession(request, response, store) {
  const sessionContext = await getSessionContext(request, store);

  if (!sessionContext) {
    sendJson(response, 200, { authenticated: false });
    return;
  }

  sendJson(response, 200, {
    authenticated: true,
    user: sessionContext.user,
  });
}

async function handleHealth(response, store) {
  await store.ensure();
  await store.ping();
  sendJson(response, 200, {
    ok: true,
    environment: NODE_ENV,
    timestamp: new Date().toISOString(),
  });
}

async function handleGetTasks(request, response, store) {
  const user = await requireUser(request, response, store);

  if (!user) {
    return;
  }

  const data = await store.read();
  const tasks = data.tasks
    .filter((task) => task.userId === user.id)
    .sort((left, right) => {
      const leftDate = new Date(left.updatedAt).getTime();
      const rightDate = new Date(right.updatedAt).getTime();
      return rightDate - leftDate;
    });

  sendJson(response, 200, { tasks });
}

async function handleCreateTask(request, response, store) {
  const user = await requireUser(request, response, store);

  if (!user) {
    return;
  }

  const payload = await readJsonBody(request);
  const updates = validateTaskPayload(payload);

  const task = {
    id: createId(),
    userId: user.id,
    title: updates.title,
    description: updates.description,
    status: updates.status,
    priority: updates.priority,
    dueDate: updates.dueDate,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await store.update((data) => {
    data.tasks.push(task);
  });

  sendJson(response, 201, { task });
}

async function handleUpdateTask(request, response, store, taskId) {
  const user = await requireUser(request, response, store);

  if (!user) {
    return;
  }

  const payload = await readJsonBody(request);
  const updates = validateTaskPayload(payload, { partial: true });

  if (Object.keys(updates).length === 0) {
    throw createHttpError(400, "No llegaron cambios para aplicar.");
  }

  const task = await store.update((data) => {
    const currentTask = data.tasks.find(
      (entry) => entry.id === taskId && entry.userId === user.id,
    );

    if (!currentTask) {
      throw createHttpError(404, "No encontre esa tarea.");
    }

    Object.assign(currentTask, updates, {
      updatedAt: new Date().toISOString(),
    });

    return currentTask;
  });

  sendJson(response, 200, { task });
}

async function handleDeleteTask(request, response, store, taskId) {
  const user = await requireUser(request, response, store);

  if (!user) {
    return;
  }

  await store.update((data) => {
    const initialLength = data.tasks.length;
    data.tasks = data.tasks.filter(
      (task) => !(task.id === taskId && task.userId === user.id),
    );

    if (data.tasks.length === initialLength) {
      throw createHttpError(404, "No encontre esa tarea.");
    }
  });

  sendNoContent(response);
}

async function serveStaticAsset(response, publicDir, pathname) {
  const normalizedPath = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.resolve(publicDir, `.${normalizedPath}`);
  const relativePath = path.relative(publicDir, filePath);

  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    throw createHttpError(403, "No tienes permiso para ver ese archivo.");
  }

  let file;

  try {
    file = await readFile(filePath);
  } catch (error) {
    if (error.code === "ENOENT") {
      throw createHttpError(404, "No encontre ese recurso.");
    }

    throw error;
  }

  const extension = path.extname(filePath).toLowerCase();
  response.writeHead(200, {
    "Content-Type":
      CONTENT_TYPES.get(extension) ?? "application/octet-stream",
  });
  response.end(file);
}

export function createTaskHarborServer(options = {}) {
  const publicDir = options.publicDir ?? DEFAULT_PUBLIC_DIR;
  const store = new DataStore(buildStoreConfig(options));

  const server = http.createServer(async (request, response) => {
    const method = request.method ?? "GET";
    const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    const pathname = requestUrl.pathname;

    try {
      if (pathname === "/api/auth/register" && method === "POST") {
        await handleRegister(request, response, store);
        return;
      }

      if (pathname === "/api/auth/login" && method === "POST") {
        await handleLogin(request, response, store);
        return;
      }

      if (pathname === "/api/auth/logout" && method === "POST") {
        await handleLogout(request, response, store);
        return;
      }

      if (pathname === "/api/auth/session" && method === "GET") {
        await handleSession(request, response, store);
        return;
      }

      if (pathname === "/api/health" && method === "GET") {
        await handleHealth(response, store);
        return;
      }

      if (pathname === "/api/tasks" && method === "GET") {
        await handleGetTasks(request, response, store);
        return;
      }

      if (pathname === "/api/tasks" && method === "POST") {
        await handleCreateTask(request, response, store);
        return;
      }

      const taskMatch = pathname.match(/^\/api\/tasks\/([A-Za-z0-9-]+)$/);

      if (taskMatch && method === "PATCH") {
        await handleUpdateTask(request, response, store, taskMatch[1]);
        return;
      }

      if (taskMatch && method === "DELETE") {
        await handleDeleteTask(request, response, store, taskMatch[1]);
        return;
      }

      if (pathname.startsWith("/api/")) {
        throw createHttpError(404, "La ruta de la API no existe.");
      }

      if (!["GET", "HEAD"].includes(method)) {
        throw createHttpError(405, "Metodo no permitido.");
      }

      await serveStaticAsset(response, publicDir, pathname);
    } catch (error) {
      if (response.writableEnded) {
        return;
      }

      const statusCode = error.statusCode ?? 500;
      const message =
        statusCode >= 500
          ? "Algo salio mal en el servidor."
          : error.message;

      sendJson(response, statusCode, { error: message });
    }
  });

  server.on("close", () => {
    void store.close();
  });

  return { server, store };
}

export async function startServer(options = {}) {
  const port = Number(
    options.port ?? readCliOption("port") ?? process.env.PORT ?? 3000,
  );
  const { server, store } = createTaskHarborServer(options);
  const storeConfig = buildStoreConfig(options);
  let isShuttingDown = false;

  async function shutdown(signal) {
    if (isShuttingDown) {
      return;
    }

    isShuttingDown = true;
    console.log(`Cerrando Task Harbor por ${signal}...`);

    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });

    await store.close();
  }

  await store.ensure();

  await new Promise((resolve) => {
    server.listen(port, resolve);
  });

  console.log(
    `Task Harbor disponible en http://localhost:${port} usando MySQL ${storeConfig.databaseName} en ${storeConfig.host}:${storeConfig.port}`,
  );

  process.once("SIGTERM", () => {
    shutdown("SIGTERM").catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
  });

  process.once("SIGINT", () => {
    shutdown("SIGINT").catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
  });

  return server;
}

if (import.meta.main) {
  startServer().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
