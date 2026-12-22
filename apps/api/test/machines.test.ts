import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/sessions.js";
import { loadConfig } from "../src/config.js";
import { createDb, runMigrations } from "../src/db/client.js";
import { machines, users } from "../src/db/schema.js";
import { decryptSecret } from "../src/machines/secret-box.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Defina DATABASE_URL (use scripts/ci-local.sh)");

const setupToken = randomBytes(24).toString("hex");
const env = { DATABASE_URL: databaseUrl, SETUP_TOKEN: setupToken, LOG_LEVEL: "silent" };
const config = loadConfig({
  ...env,
  SECRET_KEY: randomBytes(32).toString("hex"),
  WINGS_NETWORK: "teste-wings",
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

describe("cadastro de máquinas", () => {
  it("exige login", async () => {
    expect((await app.inject("/api/v1/machines")).statusCode).toBe(401);
    expect(
      (await app.inject({ method: "POST", url: "/api/v1/machines", payload: newMachine })).statusCode,
    ).toBe(401);
  });

  it("cadastra a máquina, devolve o config.yml e guarda o token só cifrado", async () => {
    const response = await register();
    expect(response.statusCode).toBe(201);
    expect(response.headers["cache-control"]).toBe("no-store");
    const { machine, wingsConfig } = response.json();
    expect(machine).toMatchObject({
      name: "Máquina principal",
      status: "offline",
      lastSeenAt: null,
      serverCount: 0,
    });

    const { tokenId, token } = credentials(wingsConfig);
    expect(tokenId).toMatch(/^[0-9a-f]{16}$/);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(wingsConfig).toContain(`uuid: "${machine.id}"`);
    expect(wingsConfig).toContain('data: "/home/jamalia/wings/volumes"');
    expect(wingsConfig).toContain('name: "teste-wings"');
    expect(wingsConfig).toContain("  port: 8140");

    const [row] = await db.select().from(machines).where(eq(machines.id, machine.id));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(decryptSecret(key, row?.tokenEncrypted ?? "", tokenId)).toBe(token);

    const again = await app.inject({ url: `/api/v1/machines/${machine.id}/wings-config`, cookies });
    expect(again.statusCode).toBe(200);
    expect(again.headers["content-type"]).toContain("text/yaml");
    expect(credentials(again.body)).toEqual({ tokenId, token });
  });

  it("lista e mostra a máquina; recusa nome repetido e dados inválidos", async () => {
    const { machine } = (await register()).json();
    expect((await register()).json().error).toBe("maquina_ja_existe");
    expect((await register({ name: "Outra", wingsPort: 70000 })).statusCode).toBe(400);
    expect((await register({ name: "Outra", dataDir: "/srv/../etc" })).statusCode).toBe(400);
    expect((await register({ name: "Outra", dataDir: "relativa/pasta" })).statusCode).toBe(400);
    expect((await register({ name: "Outra", wingsHost: "a b" })).statusCode).toBe(400);

    expect((await register({ name: "Outra", wingsHost: "example.com" })).statusCode).toBe(400);
    expect((await register({ name: "Outra", sftpPort: newMachine.wingsPort })).statusCode).toBe(400);
    expect((await app.inject(`/api/v1/machines/${machine.id}/wings-config`)).statusCode).toBe(401);
    const list = (await app.inject({ url: "/api/v1/machines", cookies })).json();
    expect(list.machines.map((m: { name: string }) => m.name)).toEqual(["Máquina principal"]);
    expect((await app.inject({ url: `/api/v1/machines/${machine.id}`, cookies })).json().id).toBe(machine.id);
    const missing = await app.inject({
      url: "/api/v1/machines/00000000-0000-4000-8000-000000000000",
      cookies,
    });
    expect(missing.statusCode).toBe(404);
  });

  it("sem SECRET_KEY recusa o cadastro com 503, sem derrubar a API", async () => {
    await app.close();
    app = await buildApp({ config: loadConfig(env), db });
    const response = await register();
    expect(response.statusCode).toBe(503);
    expect(response.json().error).toBe("chave_nao_configurada");
  });
});
