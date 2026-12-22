import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { type AddressInfo, createServer as createTcpServer } from "node:net";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/sessions.js";
import { type Config, loadConfig } from "../src/config.js";
import { createDb, runMigrations } from "../src/db/client.js";
import { machines, users } from "../src/db/schema.js";
import { portInUse } from "../src/servers/ports.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Defina DATABASE_URL (use scripts/ci-local.sh)");

const setupToken = randomBytes(24).toString("hex");
const { db, pool } = createDb(databaseUrl);
const sha = "ab".repeat(32);
let wingsToken = "";
let wingsCalls = 0;

// Paper de mentira com a versão 1.21.4 e Wings de mentira que aceita criar.
const paper = createServer((request, response) => {
  const body =
    request.url === "/v3/projects/paper/versions"
      ? { versions: [{ version: { id: "1.21.4", java: { version: { minimum: 21 } } } }] }
      : {
          id: 232,
          channel: "STABLE",
          downloads: {
            "server:default": {
              url: `https://fill-data.papermc.io/v1/objects/${sha}/paper-1.21.4-232.jar`,
              checksums: { sha256: sha },
            },
          },
        };
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
});
const wings = createServer((request, response) => {
  if (request.headers.authorization !== `Bearer ${wingsToken}`) return response.writeHead(403).end();
  wingsCalls++;
  request.resume();
  response.writeHead(202, { "content-type": "application/json" }).end("{}");
});
// Outro programa desta máquina ouvindo numa porta: é ela que a API precisa recusar.
const other = createTcpServer((socket) => socket.end());

const listen = async (server: Server | ReturnType<typeof createTcpServer>) => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
};

let busyPort = 0;
let env: Record<string, string>;

/** Painel novo com uma máquina cujo Wings é o local (127.0.0.1, o WINGS_HOST padrão). */
async function panel(extra: Record<string, string>) {
  await db.execute(sql`truncate table ${users}, ${machines} cascade`);
  const config: Config = loadConfig({ ...env, ...extra });
  const app: FastifyInstance = await buildApp({ config, db });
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
  const suggest = async (machineId = machine.id as string) =>
    app.inject({ method: "GET", url: `/api/v1/machines/${machineId}/free-port`, cookies });
  const create = (name: string, port: number) =>
    app.inject({
      method: "POST",
      url: "/api/v1/servers",
      cookies,
      payload: {
        machineId: machine.id,
        name,
        minecraftVersion: "1.21.4",
        memoryMb: 1024,
        port,
        eulaAccepted: false,
      },
    });
  return { app, suggest, create };
}

beforeAll(async () => {
  await runMigrations(db);
  busyPort = await listen(other);
  await listen(wings);
  env = {
    DATABASE_URL: databaseUrl,
    SETUP_TOKEN: setupToken,
    LOG_LEVEL: "silent",
    SECRET_KEY: randomBytes(32).toString("hex"),
    PAPER_API_URL: `http://127.0.0.1:${await listen(paper)}`,
    FIRST_GAME_PORT: String(busyPort),
  };
});

afterAll(async () => {
  for (const server of [paper, wings, other]) await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

describe("porta livre na máquina", () => {
  it("confere por TCP se algum programa ouve na porta", async () => {
    expect(await portInUse("127.0.0.1", busyPort)).toBe(true);
    const closed = createTcpServer();
    const port = await listen(closed);
    await new Promise((resolve) => closed.close(resolve));
    expect(await portInUse("127.0.0.1", port)).toBe(false);
  });

  it("não cria servidor numa porta que outro programa usa", async () => {
    const { app, create } = await panel({ PORT_CHECK_HOST: "127.0.0.1" });
    wingsCalls = 0;
    const refused = await create("Ocupada", busyPort);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe("porta_em_uso");
    expect(wingsCalls).toBe(0);
    await app.close();
  });

  it("sugere a primeira porta livre no painel e na máquina", async () => {
    const { app, suggest, create } = await panel({ PORT_CHECK_HOST: "127.0.0.1" });
    const first = (await suggest()).json().port;
    expect(first).toBeGreaterThan(busyPort);
    expect(await portInUse("127.0.0.1", first)).toBe(false);
    expect((await create("Primeiro", first)).statusCode).toBe(202);
    // A porta do servidor criado fica reservada no painel: a próxima sugestão é outra.
    expect((await suggest()).json().port).toBeGreaterThan(first);
    expect((await suggest(randomUUID())).statusCode).toBe(404);
    expect(
      (await app.inject({ method: "GET", url: `/api/v1/machines/${randomUUID()}/free-port` })).statusCode,
    ).toBe(401);
    await app.close();
  });

  it("sem PORT_CHECK_HOST, confere só as portas do painel", async () => {
    const { app, suggest } = await panel({});
    expect((await suggest()).json().port).toBe(busyPort);
    await app.close();
  });

  it("aceita só FIRST_GAME_PORT entre 1024 e 65535", () => {
    const base = { DATABASE_URL: "postgres://x/y", SETUP_TOKEN: setupToken };
    expect(loadConfig(base).firstGamePort).toBe(25565);
    expect(loadConfig(base).portCheckHost).toBeNull();
    expect(() => loadConfig({ ...base, FIRST_GAME_PORT: "80" })).toThrow(/1024/);
  });
});
