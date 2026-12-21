import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Os testes usam o mesmo banco; um arquivo por vez evita interferência.
    fileParallelism: false,
    testTimeout: 15000,
  },
});
