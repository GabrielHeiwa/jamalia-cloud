import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import * as schema from "./schema.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

export function createDb(databaseUrl: string) {
  // Sem banco, o pedido falha em até 5 s em vez de ficar parado esperando.
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10, connectionTimeoutMillis: 5_000 });
  // Sem este ouvinte, uma conexão parada que cai (banco desligado ou reiniciado) derruba o processo
  // com "Connection terminated unexpectedly". O pool descarta a conexão e abre outra no próximo pedido.
  pool.on("error", () => {});
  const db = drizzle(pool, { schema });
  return { db, pool };
}

export type Db = ReturnType<typeof createDb>["db"];

export async function runMigrations(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder });
}

// Erros de rede e códigos do PostgreSQL que indicam banco fora do ar (classe 08 e 57P01 a 57P03).
const unavailableCodes = new Set(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT"]);
const unavailableMessage = /connection terminated|timeout exceeded when trying to connect/i;

/** Diz se o erro (ou a causa dele, que o Drizzle embrulha) é o banco fora do ar. */
export function isDbUnavailable(error: unknown, depth = 0): boolean {
  if (!(error instanceof Error) || depth > 5) return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && (unavailableCodes.has(code) || /^(08|57P0[123])/.test(code))) return true;
  if (unavailableMessage.test(error.message)) return true;
  if (error instanceof AggregateError && error.errors.some((e) => isDbUnavailable(e, depth + 1))) return true;
  return isDbUnavailable(error.cause, depth + 1);
}
