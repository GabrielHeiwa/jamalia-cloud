import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/sessions.js";
import { type Config, loadConfig } from "../src/config.js";
import { createDb, runMigrations } from "../src/db/client.js";
import { machines, servers, users } from "../src/db/schema.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Defina DATABASE_URL (use scripts/ci-local.sh)");

const setupToken = randomBytes(24).toString("hex");
const { db, pool } = createDb(databaseUrl);
const sha = "ab".repeat(32);
const jarUrl = `https://fill-data.papermc.io/v1/objects/${sha}/paper-1.21.4-232.jar`;

let config: Config;
let app: FastifyInstance;
let cookies: Record<string, string>;
let paper: Server;

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

beforeAll(async () => {
  await runMigrations(db);
  // Paper de mentira: uma versão boa, uma rc, uma que pede Java 8 e uma com Java 25.
  paper = createServer((request, response) => {
    const versions = [
      { version: { id: "26.1", java: { version: { minimum: 25 } } } },
      { version: { id: "1.21.5-rc1", java: { version: { minimum: 21 } } } },
      { version: { id: "1.21.4", java: { version: { minimum: 21 } } } },
      { version: { id: "1.12.2", java: { version: { minimum: 8 } } } },
    ];
    const build = {
      id: 232,
      channel: "STABLE",
      downloads: { "server:default": { url: jarUrl, checksums: { sha256: sha } } },
    };
    const body =
      request.url === "/v3/projects/paper/versions"
        ? { versions }
        : request.url === "/v3/projects/paper/versions/1.21.4/builds/latest"
          ? build
          : null;
    response
      .writeHead(body ? 200 : 404, { "content-type": "application/json" })
      .end(JSON.stringify(body ?? {}));
  });
  const paperPort = await listen(paper);
  config = loadConfig({
    DATABASE_URL: databaseUrl,
    SETUP_TOKEN: setupToken,
    LOG_LEVEL: "silent",
    SECRET_KEY: randomBytes(32).toString("hex"),
    PAPER_API_URL: `http://127.0.0.1:${paperPort}`,
  });
});

let machineId = "";

beforeEach(async () => {
  await db.execute(sql`truncate table ${users}, ${machines} cascade`);
  app = await buildApp({ config, db });
  const setup = await app.inject({
    method: "POST",
    url: "/api/v1/auth/setup",
    payload: { setupToken, username: "demo", password: randomBytes(24).toString("hex") },
  });
  const cookie = setup.cookies.find((c) => c.name === SESSION_COOKIE);
  cookies = cookie ? { [SESSION_COOKIE]: cookie.value } : {};
  const registered = await app.inject({
    method: "POST",
    url: "/api/v1/machines",
    cookies,
    payload: {
      name: "Máquina principal",
      address: "203.0.113.10",
      wingsHost: "127.0.0.1",
      wingsPort: 8140,
      sftpPort: 2022,
      dataDir: "/home/jamalia/wings",
    },
  });
  machineId = registered.json().machine.id;
});

afterEach(async () => {
  await app.close();
});

afterAll(async () => {
  await new Promise((resolve) => paper.close(resolve));
  await pool.end();
});

/** Servidor gravado direto no banco, como se tivesse sido criado pelo painel. */
const insertServer = async (values: Partial<typeof servers.$inferInsert> = {}) => {
  const [row] = await db
    .insert(servers)
    .values({
      machineId,
      name: "Sobrevivência",
      minecraftVersion: "1.21.4",
      paperBuild: 232,
      jarUrl,
      jarSha256: sha,
      image: "ghcr.io/pelican-eggs/yolks:java_21@sha256:" + "cd".repeat(32),
      memoryMb: 2048,
      port: 25601,
      ...values,
    })
    .returning();
  if (!row) throw new Error("servidor não gravado");
  return row;
};

describe("catálogo de versões", () => {
  it("lista só versões finais do Paper com uma imagem de Java que serve", async () => {
    const response = await app.inject({ url: "/api/v1/catalog/minecraft-versions", cookies });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      versions: [
        { version: "26.1", javaVersion: 25 },
        { version: "1.21.4", javaVersion: 21 },
      ],
    });
    expect((await app.inject({ url: "/api/v1/catalog/minecraft-versions" })).statusCode).toBe(401);
  });
});

describe("uso da máquina", () => {
  it("soma a memória reservada e conta os servidores; porta repetida na mesma máquina é recusada", async () => {
    await insertServer();
    await insertServer({ name: "Criativo", port: 25602, memoryMb: 1024 });
    const machine = (await app.inject({ url: `/api/v1/machines/${machineId}`, cookies })).json();
    expect(machine).toMatchObject({ memoryReservedMb: 3072, serverCount: 2 });
    const list = (await app.inject({ url: "/api/v1/machines", cookies })).json();
    expect(list.machines[0]).toMatchObject({ memoryReservedMb: 3072, serverCount: 2 });
    await expect(insertServer({ name: "Outro" })).rejects.toThrow();
  });
});

describe("configuração", () => {
  it("aceita só IPv4 em GAME_BIND_IP", () => {
    const base = { DATABASE_URL: "postgres://x/y", SETUP_TOKEN: setupToken };
    expect(loadConfig(base).gameBindIp).toBe("0.0.0.0");
    expect(loadConfig({ ...base, GAME_BIND_IP: "127.0.0.1" }).gameBindIp).toBe("127.0.0.1");
    expect(() => loadConfig({ ...base, GAME_BIND_IP: "localhost" })).toThrow(/IPv4/);
    expect(() => loadConfig({ ...base, GAME_BIND_IP: "300.0.0.1" })).toThrow(/IPv4/);
  });
});
