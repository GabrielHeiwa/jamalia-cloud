import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/sessions.js";
import { loadConfig } from "../src/config.js";
import { createDb, runMigrations } from "../src/db/client.js";
import { machines, users } from "../src/db/schema.js";
import { checkAllMachines } from "../src/machines/monitor.js";
import { encryptSecret } from "../src/machines/secret-box.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Defina DATABASE_URL (use scripts/ci-local.sh)");

const setupToken = randomBytes(24).toString("hex");
const config = loadConfig({
  DATABASE_URL: databaseUrl,
  SETUP_TOKEN: setupToken,
  LOG_LEVEL: "silent",
  SECRET_KEY: randomBytes(32).toString("hex"),
});
const key = config.secretKey as Buffer;
const { db, pool } = createDb(databaseUrl);
let app: FastifyInstance;
let cookies: Record<string, string>;

const newMachine = {
  name: "Máquina principal",
  address: "203.0.113.10",
  wingsHost: "127.0.0.1",
  wingsPort: 8140,
  sftpPort: 2022,
  dataDir: "/home/jamalia/wings",
};
const register = (body: object = {}) =>
  app.inject({ method: "POST", url: "/api/v1/machines", cookies, payload: { ...newMachine, ...body } });
// Como o Wings: JSON em todo pedido, e "null" no corpo dos POST sem dados.
const remote = (method: "GET" | "POST", url: string, authorization?: string) =>
  app.inject({
    method,
    url: `/api/remote${url}`,
    headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
    ...(method === "POST" ? { payload: "null" } : {}),
  });

/** Lê token_id e token do config.yml devolvido pelo painel. */
function credentials(wingsConfig: string) {
  const read = (name: string) =>
    JSON.parse(new RegExp(`^${name}: (".*")$`, "m").exec(wingsConfig)?.[1] ?? '""');
  return { tokenId: read("token_id") as string, token: read("token") as string };
}

beforeAll(async () => {
  await runMigrations(db);
});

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
});

afterEach(async () => {
  await app.close();
});

afterAll(async () => {
  await pool.end();
});

describe("rotas que o Wings chama", () => {
  it("aceita só o token certo e devolve a lista vazia de servidores", async () => {
    const { tokenId, token } = credentials((await register()).json().wingsConfig);

    expect((await remote("GET", "/servers?page=0&per_page=50")).statusCode).toBe(401);
    expect((await remote("GET", "/servers", `Bearer ${tokenId}.errado`)).statusCode).toBe(403);
    expect((await remote("GET", "/servers", `Bearer ${"0".repeat(16)}.${token}`)).statusCode).toBe(403);
    const denied = await remote("GET", "/servers", `Bearer ${tokenId}.${token}x`);
    expect(denied.json()).toEqual({
      errors: [{ code: "token_invalido", status: "403", detail: "Token da máquina inválido." }],
    });

    const ok = await remote("GET", "/servers?page=0&per_page=50", `Bearer ${tokenId}.${token}`);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({
      data: [],
      meta: { current_page: 1, from: 0, last_page: 1, per_page: 50, to: 0, total: 0 },
    });
    expect((await remote("POST", "/servers/reset", `Bearer ${tokenId}.${token}`)).statusCode).toBe(204);
  });

  it("recusa token de uma máquina cifrado com outra chave", async () => {
    const tokenId = "a".repeat(16);
    await db.insert(machines).values({
      ...newMachine,
      tokenId,
      tokenEncrypted: encryptSecret(randomBytes(32), "segredo", tokenId),
    });
    expect((await remote("GET", "/servers", `Bearer ${tokenId}.segredo`)).statusCode).toBe(403);
  });
});

describe("estado da máquina", () => {
  let wings: Server;
  let wingsToken = "";

  beforeEach(async () => {
    // Wings de mentira: responde como o de verdade quando recebe o token certo.
    wings = createServer((request, response) => {
      if (request.headers.authorization !== `Bearer ${wingsToken}`) {
        response.writeHead(403).end();
        return;
      }
      const body =
        request.url === "/api/system"
          ? { version: "1.0.0", os: "linux" }
          : { memory_total: 8 * 1024 ** 3, disk_total: 100 * 1024 ** 3, disk_used: 40 * 1024 ** 3 };
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => wings.listen(0, "127.0.0.1", resolve));
  });

  afterEach(async () => {
    await new Promise((resolve) => wings.close(resolve));
  });

  const status = async (id: string) => (await app.inject({ url: `/api/v1/machines/${id}`, cookies })).json();

  it("fica online quando o Wings responde e offline quando para de responder", async () => {
    const { port } = wings.address() as AddressInfo;
    const response = (await register({ wingsPort: port })).json();
    wingsToken = credentials(response.wingsConfig).token;

    await checkAllMachines(db, key);
    expect(await status(response.machine.id)).toMatchObject({
      status: "online",
      wingsVersion: "1.0.0",
      memoryTotalMb: 8192,
      diskFreeMb: 61440,
    });

    // Passados 30 s sem resposta (aqui o Wings passa a recusar o token), a máquina fica offline.
    await db
      .update(machines)
      .set({ lastSeenAt: new Date(Date.now() - 31_000) })
      .where(eq(machines.id, response.machine.id));
    wingsToken = "outro";
    await checkAllMachines(db, key);
    expect((await status(response.machine.id)).status).toBe("offline");
  });

  it("marca offline uma máquina que nunca respondeu", async () => {
    const { machine } = (await register({ wingsPort: 1 })).json();
    await checkAllMachines(db, key);
    expect(await status(machine.id)).toMatchObject({ status: "offline", lastSeenAt: null });
  });
});
