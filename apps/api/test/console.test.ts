import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/sessions.js";
import { loadConfig } from "../src/config.js";
import { createDb, runMigrations } from "../src/db/client.js";
import { machines, servers, users } from "../src/db/schema.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Defina DATABASE_URL (use scripts/ci-local.sh)");

const setupToken = randomBytes(24).toString("hex");
const config = loadConfig({
  DATABASE_URL: databaseUrl,
  SETUP_TOKEN: setupToken,
  LOG_LEVEL: "silent",
  SECRET_KEY: randomBytes(32).toString("hex"),
  PANEL_ORIGINS: "http://painel.test:8120",
});
const { db, pool } = createDb(databaseUrl);
const panel = "http://painel.test:8120";
let app: FastifyInstance;
let apiUrl = "";
let cookie = "";
let serverId = "";

/** Abre o console como o navegador e junta quadros e o fechamento. */
function openConsole(id = serverId, headers: Record<string, string> = {}) {
  const socket = new WebSocket(`${apiUrl.replace("http", "ws")}/api/v1/servers/${id}/console`, {
    headers: { origin: panel, cookie: `${SESSION_COOKIE}=${cookie}`, ...headers },
  });
  const frames: Record<string, unknown>[] = [];
  socket.on("message", (data) => frames.push(JSON.parse(String(data))));
  const closed = new Promise<number>((resolve) => socket.on("close", (code) => resolve(code)));
  return { socket, frames, closed };
}

beforeAll(async () => {
  await runMigrations(db);
});

beforeEach(async () => {
  await db.execute(sql`truncate table ${users}, ${machines} cascade`);
  app = await buildApp({ config, db });
  apiUrl = await app.listen({ port: 0, host: "127.0.0.1" });
  const setup = await app.inject({
    method: "POST",
    url: "/api/v1/auth/setup",
    payload: { setupToken, username: "demo", password: randomBytes(24).toString("hex") },
  });
  cookie = setup.cookies.find((c) => c.name === SESSION_COOKIE)?.value ?? "";
  const registered = await app.inject({
    method: "POST",
    url: "/api/v1/machines",
    cookies: { [SESSION_COOKIE]: cookie },
    payload: {
      name: "Máquina principal",
      address: "203.0.113.10",
      wingsHost: "127.0.0.1",
      wingsPort: 8080,
      sftpPort: 2022,
      dataDir: "/srv/wings",
    },
  });
  const { machine } = registered.json();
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
  serverId = row?.id ?? "";
});

afterEach(async () => {
  await app.close();
});

afterAll(async () => {
  await pool.end();
});

describe("console ao vivo: acesso", () => {
  it("manda o estado do servidor ao conectar", async () => {
    const { frames, closed } = openConsole();
    // O repasse do Wings chega na próxima parte; por ora a conexão fecha com 4502.
    expect(await closed).toBe(4502);
    expect(frames).toEqual([{ type: "state", state: "offline" }]);
  });

  it("mostra aguardando EULA no estado", async () => {
    await db.execute(sql`update ${servers} set eula_accepted_at = null`);
    const { frames, closed } = openConsole();
    await closed;
    expect(frames).toEqual([{ type: "state", state: "awaiting_eula" }]);
  });

  it("fecha com 4401 sem sessão e 4404 sem servidor", async () => {
    const noSession = openConsole(serverId, { cookie: "" });
    expect(await noSession.closed).toBe(4401);
    expect(noSession.frames).toEqual([]);
    expect(await openConsole(randomUUID()).closed).toBe(4404);
    expect(await openConsole("nao-existe").closed).toBe(4404);
  });

  it("recusa abrir o console de outro site", async () => {
    const socket = new WebSocket(`${apiUrl.replace("http", "ws")}/api/v1/servers/${serverId}/console`, {
      headers: { origin: "https://site-malicioso.test", cookie: `${SESSION_COOKIE}=${cookie}` },
    });
    const status = await new Promise<number>((resolve) => {
      socket.on("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
      socket.on("open", () => resolve(101));
    });
    expect(status).toBe(403);
  });

  it("aceita só endereços válidos em PANEL_ORIGINS", () => {
    const base = { DATABASE_URL: "postgres://x/y", SETUP_TOKEN: setupToken };
    expect(loadConfig(base).panelOrigins).toEqual(["http://localhost:8120", "http://127.0.0.1:8120"]);
    expect(
      loadConfig({ ...base, PANEL_ORIGINS: "https://painel.test/, http://10.0.0.5:8120" }).panelOrigins,
    ).toEqual(["https://painel.test", "http://10.0.0.5:8120"]);
    expect(() => loadConfig({ ...base, PANEL_ORIGINS: "painel.test" })).toThrow(/PANEL_ORIGINS/);
    expect(() => loadConfig({ ...base, PANEL_ORIGINS: "http://painel.test/console" })).toThrow(
      /PANEL_ORIGINS/,
    );
  });
});
