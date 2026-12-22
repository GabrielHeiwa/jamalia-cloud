import pg from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createDb, runMigrations } from "../src/db/client.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Defina DATABASE_URL (use scripts/ci-local.sh)");

const env = { SETUP_TOKEN: "x".repeat(24), LOG_LEVEL: "silent" };
const poolUrl = new URL(databaseUrl);
poolUrl.searchParams.set("application_name", "jamalia-teste-banco-fora");
const live = createDb(poolUrl.toString());
// Porta 1 nesta máquina: nada escuta ali, então a conexão é recusada como num banco desligado.
const down = createDb("postgres://jamalia:x@127.0.0.1:1/jamalia");

afterAll(async () => {
  await live.pool.end();
  await down.pool.end();
});

describe("banco fora do ar", () => {
  it("não derruba a API quando o banco corta as conexões e volta a responder sozinha", async () => {
    await runMigrations(live.db);
    const app = await buildApp({ config: loadConfig({ ...env, DATABASE_URL: databaseUrl }), db: live.db });
    expect((await app.inject("/api/v1/health")).statusCode).toBe(200);
    expect(live.pool.idleCount).toBeGreaterThan(0);

    // O teste não escuta o erro do pool: sem o ouvinte da API, a conexão cortada derruba o processo.
    const admin = new pg.Client({ connectionString: databaseUrl });
    await admin.connect();
    await admin.query(
      "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'jamalia-teste-banco-fora'",
    );
    await admin.end();
    await vi.waitFor(() => expect(live.pool.totalCount).toBe(0));

    const response = await app.inject("/api/v1/health");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
    await app.close();
  });

  it("responde 503 com erro claro enquanto não alcança o banco", async () => {
    const app = await buildApp({ config: loadConfig({ ...env, DATABASE_URL: "postgres://x" }), db: down.db });
    const health = await app.inject("/api/v1/health");
    expect(health.statusCode).toBe(503);
    expect(health.headers["retry-after"]).toBe("5");
    expect(health.json()).toEqual({
      error: "banco_indisponivel",
      message: "O banco de dados está fora do ar. Tente de novo em alguns segundos.",
    });

    const login = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "heiwa", password: "uma senha bem comprida" },
    });
    expect(login.statusCode).toBe(503);
    expect(login.json()).toMatchObject({ error: "banco_indisponivel" });
    await app.close();
  });
});
