import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir } from "./servidor";

// Publicar recebe 409 sem prévia nova (outra sessão publicou e mudou o rascunho). A janela só pede
// para conferir "a prévia nova" quando a leitura do rascunho deu certo e a prévia nova está nela.

const botao = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const janela = (page: Page) => page.getByRole("dialog");
const publicar = (page: Page) => janela(page).getByRole("button", { name: "Publicar", exact: true });

async function abrirJanela(page: Page) {
  await abrir(page);
  const r = await revisoesFalsas(page);
  await page.getByRole("link", { name: "Configurações" }).click();
  await page.getByLabel(/Limite de CPU/).fill("125");
  await botao(page, "Salvar rascunho").click();
  await expect(page.getByText(/Há um rascunho salvo/)).toBeVisible();
  await botao(page, "Publicar").click();
  await expect(publicar(page)).toBeEnabled();
  let publicacoes = 0;
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/draft/publish")) publicacoes++;
  });
  r.publicarPorFora({ cpuPercent: 150 });
  r.editarPorFora({ cpuPercent: 180 });
  return () => publicacoes;
}

test("409 sem prévia e a leitura falha: não promete prévia nova e não publica", async ({ page }) => {
  const publicacoes = await abrirJanela(page);
  let falhou = false;
  await page.route(/\/draft$/, (route) => {
    if (falhou || route.request().method() !== "GET") return route.fallback();
    falhou = true;
    return route.abort("failed");
  });
  await publicar(page).click();
  await expect(
    janela(page).getByText("O rascunho mudou depois que você abriu esta janela. Nada foi publicado."),
  ).toBeVisible();
  await expect(janela(page).getByText(/Confira a prévia nova/)).toHaveCount(0);
  await expect(publicar(page)).toBeDisabled();
  expect(publicacoes()).toBe(1);
});

test("409 sem prévia e a leitura dá certo: a janela mostra a prévia nova e deixa publicar", async ({
  page,
}) => {
  const publicacoes = await abrirJanela(page);
  await publicar(page).click();
  await expect(janela(page).getByText(/Confira a prévia nova e publique de novo/)).toBeVisible();
  await expect(janela(page)).toContainText("180%");
  await expect(publicar(page)).toBeEnabled();
  expect(publicacoes()).toBe(1);
});
