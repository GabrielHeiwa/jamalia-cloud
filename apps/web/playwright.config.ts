import { defineConfig, devices } from "@playwright/test";

// O painel, a API e o banco precisam estar no ar: scripts/e2e-web.sh sobe tudo e roda estes testes.
export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: process.env.JAMALIA_E2E_URL ?? "http://localhost:8120",
    locale: "pt-BR",
    timezoneId: "America/Sao_Paulo",
    trace: "retain-on-failure",
    video: { mode: "on", size: { width: 1280, height: 800 } },
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
  ],
});
