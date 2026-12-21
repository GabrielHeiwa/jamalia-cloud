import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createDb, runMigrations } from "./db/client.js";

const config = loadConfig();
const { db, pool } = createDb(config.databaseUrl);
await runMigrations(db);

const app = await buildApp({ config, db });
pool.on("error", (error) =>
  app.log.warn({ err: error }, "conexão com o banco caiu; o pool reconecta sozinho"),
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  });
}

await app.listen({ host: config.host, port: config.port });
