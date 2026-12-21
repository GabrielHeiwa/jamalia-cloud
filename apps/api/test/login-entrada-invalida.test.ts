import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createDb, runMigrations } from "../src/db/client.js";
import { users } from "../src/db/schema.js";

// Teste do Revisor (PR #2): hoje fica vermelho. Um nome de usuário com byte nulo chega ao
// PostgreSQL, que recusa o texto, e o login responde 500 em vez de recusar a entrada.
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Defina DATABASE_URL (use scripts/ci-local.sh)");

const setupToken = "codigo-de-teste-com-mais-de-24-caracteres";
const config = loadConfig({ DATABASE_URL: databaseUrl, SETUP_TOKEN: setupToken, LOG_LEVEL: "silent" });
const { db, pool } = createDb(databaseUrl);
let app: FastifyInstance;

beforeAll(async () => {
  await runMigrations(db);
});

beforeEach(async () => {
  await db.execute(sql`truncate table ${users} cascade`);
  app = await buildApp({ config, db });
});

afterEach(async () => {
  await app.close();
});

afterAll(async () => {
  await pool.end();
});

it("login com byte nulo no nome de usuário é recusado (400 ou 401), nunca 500", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { username: "hei\u0000wa", password: "uma senha bem comprida" },
  });
  expect([400, 401]).toContain(response.statusCode);
});
