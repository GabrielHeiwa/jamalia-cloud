import { expect, test } from "@playwright/test";
import { abrir, fotos } from "./servidor";

test("console recebe mensagens e aceita comandos", async ({ page }) => {
  await abrir(page);
  await page.getByRole("link", { name: "Console" }).click();
  const log = page.getByRole("log");
  await expect(log).toContainText("Mundo carregado");
  await page.getByLabel("Comando", { exact: true }).fill("list");
  await page.getByRole("button", { name: "Enviar" }).click();
  await expect(log).toContainText("Nenhum jogador conectado");
  await expect(log).toContainText("Progresso do mundo salvo", { timeout: 9000 });
  await fotos(page, "10-console");
});
