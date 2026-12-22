import { createDb, runMigrations } from "./client.js";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("Variável de ambiente DATABASE_URL não definida");

const { db, pool } = createDb(url);
await runMigrations(db);
await pool.end();
console.log("Migrações aplicadas");
