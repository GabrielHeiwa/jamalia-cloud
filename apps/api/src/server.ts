import { buildApp } from "./app.js";
import { startBackupSchedule } from "./backups/schedule.js";
import { loadConfig } from "./config.js";
import { createDb, runMigrations } from "./db/client.js";
import { startMachineMonitor } from "./machines/monitor.js";
import { RevisionRepos } from "./revisions/git.js";
import { bootstrapRevisions } from "./revisions/store.js";

const config = loadConfig();
const { db, pool } = createDb(config.databaseUrl);
await runMigrations(db);

const app = await buildApp({ config, db });
pool.on("error", (error) =>
  app.log.warn({ err: error }, "conexão com o banco caiu; o pool reconecta sozinho"),
);

const stopMonitor = config.secretKey ? startMachineMonitor(db, config.secretKey, app.log) : () => {};
// Backup diário, limpeza dos presos (E2-07). A retenção roda quando cada backup fica pronto.
const stopBackups = config.secretKey ? startBackupSchedule(db, config, config.secretKey, app.log) : () => {};
if (!config.secretKey)
  app.log.warn("SECRET_KEY não definida: cadastro e estado das máquinas ficam desligados");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    stopMonitor();
    stopBackups();
    await app.close();
    await pool.end();
    process.exit(0);
  });
}

await app.listen({ host: config.host, port: config.port });

// Servidores de antes das revisões ganham a revisão 1 a partir do estado atual (E2-03).
if (config.secretKey) {
  void bootstrapRevisions(db, config, new RevisionRepos(config.revisionsDir), app.log).catch((error) =>
    app.log.warn({ err: error }, "não deu para criar as revisões iniciais"),
  );
}
