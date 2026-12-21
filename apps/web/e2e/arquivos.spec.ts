import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { abrir, fotos } from "./servidor";

test("arquivos por pasta, edição, envio e download", async ({ page }) => {
  await abrir(page);
  await page.getByRole("link", { name: "Arquivos" }).click();
  const botao = (name: string) => page.getByRole("button", { name, exact: true });
  const editor = page.getByLabel("Conteúdo");
  await expect(botao("server.properties")).toBeVisible();
  await fotos(page, "11-arquivos");
  await botao("server.properties").click();
  await expect(editor).toHaveValue(/max-players=20/);
  await editor.fill((await editor.inputValue()).replace("max-players=20", "max-players=12"));
  await fotos(page, "12-editor");
  page.once("dialog", (d) => d.dismiss());
  await botao("Voltar").click();
  await botao("Salvar").click();
  await expect(page.getByText("Arquivo salvo.")).toBeVisible();
  await botao("Voltar").click();
  await botao("server.properties").click();
  await expect(editor).toHaveValue(/max-players=12/);
  await botao("Voltar").click();
  await botao("plugins").click();
  await expect(page.getByText("Pasta vazia.")).toBeVisible();
  const file = {
    name: "exemplo.bin",
    mimeType: "application/octet-stream",
    buffer: Buffer.from([0, 255, 7]),
  };
  const chooser = page.waitForEvent("filechooser");
  await botao("Enviar arquivos").click();
  await (await chooser).setFiles([
    file,
    { name: "a & b.txt", mimeType: "text/plain", buffer: Buffer.from("olá") },
  ]);
  await botao(file.name).click();
  await expect(page.locator(".notice-error")).toContainText("não é texto");
  const download = page.waitForEvent("download");
  await botao("Baixar exemplo.bin").click();
  expect(await readFile(await (await download).path())).toEqual(file.buffer);
  await botao("a & b.txt").click();
  await expect(editor).toHaveValue("olá");
  await botao("Voltar").click();
  await botao("Voltar").click();
  await expect(botao(file.name)).toHaveCount(0);
});
