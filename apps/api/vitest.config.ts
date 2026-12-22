import { defineConfig } from "vitest/config";

// Os testes limpam tabelas. Recuse outro banco antes de carregar qualquer suíte.
const target = new URL(process.env.DATABASE_URL ?? "postgres://localhost/");
if (target.pathname !== "/jamalia_test" || target.search || target.hash) {
  throw new Error("Use scripts/ci-local.sh com o banco descartável jamalia_test, sem parâmetros na URL.");
}

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Os testes usam o mesmo banco; um arquivo por vez evita interferência.
    fileParallelism: false,
    testTimeout: 15000,
  },
});
