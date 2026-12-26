import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir, fotos } from "./servidor";

const botao = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function configuracoes(page: Page) {
  await abrir(page);
  await revisoesFalsas(page);
  await page.getByRole("link", { name: "Configurações" }).click();
  await expect(page.getByText("Estes são os valores da revisão 1")).toBeVisible();
}

test("salvar e descartar o rascunho sem mudar o servidor", async ({ page }) => {
  await configuracoes(page);
  await expect(page.getByText("Nada novo para salvar.")).toBeVisible();
  await fotos(page, "21-configuracoes");
  await page.getByLabel("Memória").selectOption({ label: "6 GB" });
  await page.getByLabel("Limite de CPU, em % (opcional)").fill("150");
  await expect(page.getByText("Salvar não muda o servidor.")).toBeVisible();
  await botao(page, "Salvar rascunho").click();
  await expect(page.getByText("Rascunho salvo.", { exact: true })).toBeVisible();
  await expect(
    page.getByText(/Há um rascunho salvo .* com 2 mudanças\. O servidor ainda não mudou\./),
  ).toBeVisible();
  await expect(page.getByLabel("Memória")).toHaveValue("6144");
  await fotos(page, "22-rascunho");

  page.once("dialog", (dialog) => dialog.accept());
  await botao(page, "Descartar").click();
  await expect(page.getByText("Rascunho descartado.")).toBeVisible();
  await expect(page.getByText("Estes são os valores da revisão 1")).toBeVisible();
  await expect(page.getByLabel("Memória")).toHaveValue("4096");
});
