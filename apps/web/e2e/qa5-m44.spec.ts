import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir } from "./servidor";

// Revisor, rodada 5. Cobre duas mutações do painel que a suíte do repositório deixa passar:
// 19 (#44): com uma versão mais antiga do Minecraft, Publicar só libera depois da caixa marcada.
// 21 (#47): tirar a linha de uma senha guardada manda a remoção para a API e a prévia mostra "Apagada".
const botao = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("QA5 M19 • versão mais antiga do Minecraft: Publicar fica travado até marcar a caixa", async ({
  page,
}) => {
  await abrir(page);
  await revisoesFalsas(page);
  await page.getByRole("link", { name: "Configurações" }).click();
  await page.getByLabel("Versão do Minecraft").selectOption("1.21.1");
  await botao(page, "Salvar rascunho").click();
  await botao(page, "Publicar").click();
  const dialogo = page.getByRole("dialog");
  const caixa = dialogo.getByRole("checkbox", {
    name: /versão mais antiga do Minecraft pode estragar o mundo/,
  });
  const publicar = dialogo.getByRole("button", { name: "Publicar" });
  await expect(caixa).toBeVisible();
  await expect(caixa).not.toBeChecked();
  await expect(publicar).toBeDisabled();
  await caixa.check();
  await expect(publicar).toBeEnabled();
  await caixa.uncheck();
  await expect(publicar).toBeDisabled();
});

test("QA5 M21 • tirar a linha de uma senha guardada manda a remoção para a API", async ({ page }) => {
  await abrir(page);
  await revisoesFalsas(page);
  const gravados: { secrets?: Record<string, string | null> }[] = [];
  page.on("request", (req) => {
    if (req.method() === "PUT" && req.url().endsWith("/draft")) gravados.push(req.postDataJSON());
  });
  await page.getByRole("link", { name: "Configurações" }).click();
  await page.getByRole("button", { name: "Remover rcon.password" }).click();
  await botao(page, "Salvar rascunho").click();
  await expect.poll(() => gravados.length).toBe(1);
  expect(gravados[0]?.secrets).toEqual({ "rcon.password": null });
  await botao(page, "Publicar").click();
  await expect(
    page.getByRole("dialog").getByRole("row", { name: /rcon\.password\s*Senha guardada\s*Apagada/ }),
  ).toBeVisible();
});
