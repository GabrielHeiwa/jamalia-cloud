import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/sessions.js";
import { loadConfig } from "../src/config.js";
import { createDb, runMigrations } from "../src/db/client.js";
import { machines, servers, users } from "../src/db/schema.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Defina DATABASE_URL (use scripts/ci-local.sh)");

const setupToken = randomBytes(24).toString("hex");
const { db, pool } = createDb(databaseUrl);
const steve = { uuid: "8667ba71-b85a-4004-af54-457a9734eed7", name: "Steve" };
const alex = { uuid: "ec561538-f3fd-461d-aff5-086b22154bce", name: "Alex" };
let app: FastifyInstance;
let wingsToken = "";

// Wings de mentira que demora para ler arquivos: assim duas mudanças juntas leem ao mesmo tempo.
const disk = new Map<string, string>();
const wings = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => {
    body += chunk;
  });
  request.on("end", () => {
    if (request.headers.authorization !== `Bearer ${wingsToken}`) return response.writeHead(403).end();
    const url = new URL(request.url ?? "", "http://wings");
    const file = url.searchParams.get("file") ?? "";
    if (url.pathname.endsWith("/files/contents")) {
      const text = disk.get(file);
      setTimeout(() => response.writeHead(text === undefined ? 404 : 200).end(text ?? "{}"), 100);
      return;
    }
    if (url.pathname.endsWith("/files/write")) {
      disk.set(file, body);
      return response.writeHead(204).end();
    }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ state: "offline" }));
  });
});
const mojang: Server = createServer((_request, response) => {
  response
    .writeHead(200, { "content-type": "application/json" })
    .end(JSON.stringify({ id: steve.uuid.replaceAll("-", ""), name: steve.name }));
});

const listen = async (server: Server) => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
};

beforeAll(async () => {
  await runMigrations(db);
  await db.execute(sql`truncate table ${users}, ${machines} cascade`);
  await listen(wings);
  const config = loadConfig({
    DATABASE_URL: databaseUrl,
    SETUP_TOKEN: setupToken,
    LOG_LEVEL: "silent",
    SECRET_KEY: randomBytes(32).toString("hex"),
    MOJANG_API_URL: `http://127.0.0.1:${await listen(mojang)}/`,
  });
  app = await buildApp({ config, db });
});

afterAll(async () => {
  await app.close();
  await new Promise((resolve) => wings.close(resolve));
  await new Promise((resolve) => mojang.close(resolve));
  await pool.end();
});

it("duas mudanças ao mesmo tempo na lista de jogadores não se atropelam", async () => {
  const setup = await app.inject({
    method: "POST",
    url: "/api/v1/auth/setup",
    payload: { setupToken, username: "demo", password: randomBytes(24).toString("hex") },
  });
  const cookies = { [SESSION_COOKIE]: setup.cookies.find((c) => c.name === SESSION_COOKIE)?.value ?? "" };
  const registered = await app.inject({
    method: "POST",
    url: "/api/v1/machines",
    cookies,
    payload: {
      name: "Máquina principal",
      address: "203.0.113.10",
      wingsHost: "127.0.0.1",
      wingsPort: (wings.address() as AddressInfo).port,
      sftpPort: 2022,
      dataDir: "/srv/wings",
    },
  });
  const { machine, wingsConfig } = registered.json();
  wingsToken = JSON.parse(/^token: (".*")$/m.exec(wingsConfig)?.[1] ?? '""');
  const [row] = await db
    .insert(servers)
    .values({
      machineId: machine.id,
      name: "Sobrevivência",
      minecraftVersion: "1.21.4",
      paperBuild: 232,
      jarUrl: "https://fill-data.papermc.io/v1/objects/x/paper.jar",
      jarSha256: "ab".repeat(32),
      image: `ghcr.io/pelican-eggs/yolks:java_21@sha256:${"cd".repeat(32)}`,
      memoryMb: 2048,
      port: 25601,
      state: "offline",
      eulaAcceptedAt: new Date(),
    })
    .returning();
  const route = `/api/v1/servers/${row?.id}/allowlist/players`;
  disk.set("/whitelist.json", `${JSON.stringify([alex])}\n`);

  // Entra o Steve e sai o Alex ao mesmo tempo: no fim, só o Steve fica.
  const [added, removed] = await Promise.all([
    app.inject({ method: "POST", url: route, cookies, payload: { name: "Steve" } }),
    app.inject({ method: "DELETE", url: `${route}/${alex.uuid}`, cookies }),
  ]);
  expect(added.statusCode).toBe(201);
  expect(removed.statusCode).toBe(204);
  expect(JSON.parse(disk.get("/whitelist.json") ?? "[]")).toEqual([steve]);
});
