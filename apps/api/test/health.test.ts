import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createDb, runMigrations } from "../src/db/client.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Defina DATABASE_URL (use scripts/ci-local.sh)");

const { db, pool } = createDb(databaseUrl);
const env = { DATABASE_URL: databaseUrl, SETUP_TOKEN: "x".repeat(24), LOG_LEVEL: "silent" };
const app = await buildApp({ config: loadConfig(env), db });

beforeAll(async () => {
  await runMigrations(db);
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("base da API", () => {
  it("responde à verificação de saúde com o banco ligado", async () => {
    const response = await app.inject("/api/v1/health");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
  });

  it("aplica as migrações e pode rodá-las de novo sem erro", async () => {
    await runMigrations(db);
    const { rows } = await pool.query(
      "select table_name from information_schema.tables where table_schema = 'public'",
    );
    expect(rows.map((r) => r.table_name).sort()).toEqual(["sessions", "users"]);
  });

  it("exige DATABASE_URL", () => {
    expect(() => loadConfig({})).toThrow("DATABASE_URL");
  });

  it("devolve erro no formato da API para rota inexistente", async () => {
    const response = await app.inject("/api/v1/nao-existe");
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: "nao_encontrado" });
  });
});
