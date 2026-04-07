import assert from "node:assert/strict";
import path from "node:path";
import { randomUUID } from "node:crypto";
import test from "node:test";
import mysql from "mysql2/promise";

import { createTaskHarborServer } from "../src/server.js";

test("registro, sesion y CRUD de tareas funcionan", async (t) => {
  const publicDir = path.join(process.cwd(), "public");
  const databaseName = `task_harbor_test_${randomUUID().replaceAll("-", "")}`;
  const dbConfig = {
    host: process.env.DB_HOST ?? "127.0.0.1",
    port: Number(process.env.DB_PORT ?? 3306),
    user: process.env.DB_USER ?? "root",
    password: process.env.DB_PASSWORD ?? "",
  };
  const { server, store } = createTaskHarborServer({
    publicDir,
    databaseName,
    legacySqlitePath: "",
    ...dbConfig,
  });

  await new Promise((resolve) => server.listen(0, resolve));

  t.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    await store.close();

    const connection = await mysql.createConnection(dbConfig);

    try {
      await connection.query(`DROP DATABASE IF EXISTS \`${databaseName}\``);
    } finally {
      await connection.end();
    }
  });

  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  let cookie = "";

  async function request(pathname, options = {}) {
    const headers = new Headers(options.headers ?? {});

    if (cookie) {
      headers.set("Cookie", cookie);
    }

    if (options.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const response = await fetch(`${baseUrl}${pathname}`, {
      ...options,
      headers,
    });
    const setCookie = response.headers.get("set-cookie");

    if (setCookie) {
      cookie = setCookie.split(";", 1)[0];
    }

    const contentType = response.headers.get("content-type") ?? "";
    const payload = contentType.includes("application/json")
      ? await response.json()
      : null;

    return { response, payload };
  }

  const registration = await request("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      username: "naza_dev",
      password: "supersegura",
    }),
  });

  assert.equal(registration.response.status, 201);
  assert.equal(registration.payload.user.username, "naza_dev");
  assert.match(cookie, /^taskharbor_session=/);

  const session = await request("/api/auth/session");
  assert.equal(session.response.status, 200);
  assert.equal(session.payload.authenticated, true);

  const health = await request("/api/health");
  assert.equal(health.response.status, 200);
  assert.equal(health.payload.ok, true);

  const created = await request("/api/tasks", {
    method: "POST",
    body: JSON.stringify({
      title: "Preparar landing",
      description: "Definir textos y hero principal",
      priority: "high",
      status: "todo",
      dueDate: "2026-04-10",
    }),
  });

  assert.equal(created.response.status, 201);
  assert.equal(created.payload.task.title, "Preparar landing");

  const updated = await request(`/api/tasks/${created.payload.task.id}`, {
    method: "PATCH",
    body: JSON.stringify({
      status: "doing",
      description: "Hero listo, faltan pruebas",
    }),
  });

  assert.equal(updated.response.status, 200);
  assert.equal(updated.payload.task.status, "doing");

  const list = await request("/api/tasks");
  assert.equal(list.response.status, 200);
  assert.equal(list.payload.tasks.length, 1);
  assert.equal(list.payload.tasks[0].status, "doing");

  const logout = await request("/api/auth/logout", {
    method: "POST",
  });
  assert.equal(logout.response.status, 204);

  const afterLogout = await request("/api/tasks");
  assert.equal(afterLogout.response.status, 401);
});
