import { expect, test } from "@playwright/test";
import { abrir, fotos } from "./servidor";

test("lista ligada, nomes válidos, persistência e remoção confirmada", async ({ page }) => {
  await abrir(page);
  await page.getByRole("link", { name: "Jogadores" }).click();
  await expect(page.getByText("Lista ligada", { exact: true })).toBeVisible();
  await expect(page.getByText("Nenhum jogador na lista.")).toBeVisible();
  const campo = page.getByLabel("Nome no Minecraft");
  async function incluir(nome: string) {
    await campo.fill(nome);
    await page.getByRole("button", { name: "Adicionar" }).click();
  }
  await incluir("??");
  await expect(page.locator(".notice-error")).toContainText("3 a 16");
  await incluir("Lua_07");
  await incluir("lua_07");
  await expect(page.locator(".notice-error")).toContainText("já está");
  await incluir("Cedro");
  await incluir("Orion_42");
  await page.reload();
  const remover = page.getByRole("button", { name: "Remover Lua_07" });
  await expect(remover).toBeVisible();
  await fotos(page, "13-jogadores");
  await remover.click();
  await page.getByRole("button", { name: "Cancelar" }).click();
  await remover.click();
  await page.getByRole("button", { name: "Confirmar remoção" }).click();
  await expect(remover).toHaveCount(0);
  await expect(page.getByText("Lua_07 saiu da lista.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Remover Cedro" })).toBeVisible();
  await expect(remover).toHaveCount(0);
});
