import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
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
let machineToken = "";
let serverId = "";

// Wings de mentira: confere a origem e o token, e responde como o console do Wings 1.0.0.
const wings = new WebSocketServer({ port: 0, host: "127.0.0.1" });
let upgrades: { url?: string; origin?: string }[] = [];
let fromApi: { event: string; args: string[] }[] = [];
let wingsSocket: WebSocket | undefined;
wings.on("connection", (socket, request) => {
  upgrades.push({ url: request.url, origin: request.headers.origin });
  wingsSocket = socket;
  socket.on("message", (data) => {
    const message = JSON.parse(String(data));
    fromApi.push(message);
    const say = (event: string, args: string[] = []) => socket.send(JSON.stringify({ event, args }));
    if (message.event === "auth") {
      say("auth success");
      say("status", ["running"]);
    }
    if (message.event === "send logs") {
      say("console output", ['\u001b[32m[12:00:00 INFO]: Done (3.2s)! For help, type "help"\u001b[0m']);
      say("stats", [JSON.stringify({ cpu_absolute: 12.345, memory_bytes: 1536 * 1024 * 1024 })]);
    }
  });
});

/** Lê o payload do JWT conferindo a assinatura HS256 com o token da máquina. */
function verifyJwt(jwt: string) {
  const [header = "", payload = "", signature = ""] = jwt.split(".");
  const expected = createHmac("sha256", machineToken).update(`${header}.${payload}`).digest("base64url");
  expect(signature).toBe(expected);
  return JSON.parse(Buffer.from(payload, "base64url").toString());
}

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

async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("tempo esgotado esperando o console");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

beforeAll(async () => {
  await runMigrations(db);
});

beforeEach(async () => {
  await db.execute(sql`truncate table ${users}, ${machines} cascade`);
  upgrades = [];
  fromApi = [];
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
      wingsPort: (wings.address() as AddressInfo).port,
      sftpPort: 2022,
      dataDir: "/srv/wings",
    },
  });
  const { machine, wingsConfig } = registered.json();
  machineToken = JSON.parse(/^token: (".*")$/m.exec(wingsConfig)?.[1] ?? '""');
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
  await new Promise((resolve) => wings.close(resolve));
  await pool.end();
});

describe("console ao vivo", () => {
  it("repassa o console do Wings: estado, linhas sem cor, uso e comandos", async () => {
    const { socket, frames } = openConsole();
    await until(() => frames.some((frame) => frame.type === "stats"));
    expect(upgrades).toEqual([{ url: `/api/servers/${serverId}/ws`, origin: config.wingsPanelUrl }]);

    const auth = fromApi[0];
    expect(auth?.event).toBe("auth");
    const claims = verifyJwt(auth?.args[0] ?? "");
    expect(claims).toMatchObject({
      server_uuid: serverId,
      user_uuid: expect.any(String),
      scope: "websocket",
      permissions: expect.arrayContaining(["websocket.connect", "control.console"]),
    });
    expect(claims.exp - claims.iat).toBe(600);
    expect(fromApi[1]?.event).toBe("send logs");

    expect(frames[0]).toEqual({ type: "state", state: "offline" });
    expect(frames).toContainEqual({ type: "state", state: "running" });
    expect(frames).toContainEqual({
      type: "log",
      line: '[12:00:00 INFO]: Done (3.2s)! For help, type "help"',
      at: expect.any(String),
    });
    expect(frames).toContainEqual({ type: "stats", cpuPercent: 12.3, memoryMb: 1536 });

    socket.send(JSON.stringify({ type: "command", command: " say Olá! " }));
    await until(() => fromApi.some((message) => message.event === "send command"));
    expect(fromApi.at(-1)).toEqual({ event: "send command", args: ["say Olá!"] });

    for (const bad of ["{", JSON.stringify({ type: "command", command: "say a\nop demo" })]) {
      socket.send(bad);
    }
    await until(() => frames.filter((frame) => frame.type === "error").length === 2);
    expect(frames.filter((frame) => frame.error === "mensagem_invalida")).toHaveLength(2);

    // Token perto de vencer: a API manda outro.
    wingsSocket?.send(JSON.stringify({ event: "token expiring", args: [] }));
    await until(() => fromApi.filter((message) => message.event === "auth").length === 2);
    socket.close();
  });

  it("não manda comando com o servidor desligado e mostra aguardando EULA", async () => {
    await db.execute(sql`update ${servers} set eula_accepted_at = null`);
    const { socket, frames } = openConsole();
    await until(() => frames.some((frame) => frame.state === "running"));
    wingsSocket?.send(JSON.stringify({ event: "status", args: ["offline"] }));
    await until(() => frames.some((frame) => frame.state === "awaiting_eula"));
    socket.send(JSON.stringify({ type: "command", command: "list" }));
    await until(() => frames.some((frame) => frame.error === "servidor_desligado"));
    expect(fromApi.some((message) => message.event === "send command")).toBe(false);
    socket.close();
  });

  it("fecha com 4401 sem sessão, 4404 sem servidor e 4502 se o Wings cair", async () => {
    expect(await openConsole(serverId, { cookie: "" }).closed).toBe(4401);
    expect(await openConsole(randomUUID()).closed).toBe(4404);
    expect(await openConsole("nao-existe").closed).toBe(4404);
    expect(upgrades).toEqual([]);

    const { frames, closed } = openConsole();
    await until(() => frames.some((frame) => frame.state === "running"));
    wingsSocket?.close();
    expect(await closed).toBe(4502);

    // Máquina sem Wings ouvindo na porta: 4502.
    await db.update(machines).set({ wingsPort: 1 });
    expect(await openConsole().closed).toBe(4502);
  });

  it("id com 36 traços fecha com 4404, sem erro 500", async () => {
    expect(await openConsole("-".repeat(36)).closed).toBe(4404);
    expect(await openConsole("g".repeat(8) + randomUUID().slice(8)).closed).toBe(4404);
    expect(upgrades).toEqual([]);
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
    expect(upgrades).toEqual([]);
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
