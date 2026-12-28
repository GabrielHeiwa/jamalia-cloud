import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir } from "./servidor";

const botao = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const janela = (page: Page) => page.getByRole("dialog");
const confirmar = (page: Page) => janela(page).getByRole("button", { name: "Publicar", exact: true });

test("QA7 R1 • a resposta anterior à confirmação não pode desfazer o sucesso", async ({ page }) => {
  await abrir(page);
  const r = await revisoesFalsas(page, { maquinaFora: true });
  r.publicarPorFora({ cpuPercent: 125 });
  await page.getByRole("link", { name: "Revisões", exact: true }).click();
  const aplicar = botao(page, "Aplicar de novo");
  await expect(aplicar).toBeEnabled();
  r.publicarPorFora({ cpuPercent: 150 });
  let pedidos = 0;
  await page.route("**/revisions/apply", (route) => {
    if (++pedidos > 1) return route.fallback();
    return route.fulfill({
      status: 409,
      json: {
        error: "previa_desatualizada",
        message: "Confira a prévia.",
        preview: {
          changes: [{ kind: "setting", key: "cpuPercent", change: "changed", from: null, to: 150 }],
          needs: "live",
          reasons: [],
          downgrade: false,
          baseRevision: 3,
          version: "nova",
        },
      },
    });
  });
  // A primeira lista é a do 409. Deixar a segunda, a do sucesso, passar na frente.
  let leituras = 0;
  let soltar = () => {};
  const espera = new Promise<void>((resolve) => {
    soltar = resolve;
  });
  const rev = (number: number) => ({
    number,
    author: "dono",
    createdAt: "2026-12-20T12:00:00.000Z",
    note: null,
    restoredFrom: null,
    commit: "c" + String(number),
  });
  await page.route(/\/revisions$/, async (route) => {
    if (++leituras > 1 || pedidos > 1) return route.fallback();
    await espera;
    await route.fulfill({
      json: { currentRevision: 3, appliedRevision: 1, revisions: [rev(3), rev(2), rev(1)] },
    });
  });
  const alvo = janela(page).getByRole("button", { name: "Aplicar a revisão 3" });
  try {
    await aplicar.click();
    await expect.poll(async () => leituras > 0 || (await alvo.isVisible())).toBe(true);
    // Também se aceita que a tela espere a primeira leitura antes de permitir a confirmação.
    if (!(await alvo.isVisible()) || !(await alvo.isEnabled())) soltar();
    const limite = setTimeout(soltar, 3000);
    await alvo.click();
    await expect.poll(() => pedidos).toBe(2);
    await expect(page.getByText(/^Revisão 3 aplicada\./)).toBeVisible();
    clearTimeout(limite);
  } finally {
    soltar();
  }
  await page.waitForLoadState("networkidle");
  const linha = page.getByRole("row").filter({ has: page.getByText("Revisão 3", { exact: true }) });
  await expect(linha).toContainText("No servidor");
  await expect(page.getByText(/^Revisão 3 aplicada\./)).toBeVisible();
  await expect(aplicar).toHaveCount(0);
  await expect(page.getByText(/ainda não chegou ao servidor/)).toHaveCount(0);
  expect(pedidos).toBe(2);
});

async function rascunho(page: Page, fora = false) {
  await abrir(page);
  const r = await revisoesFalsas(page, { maquinaFora: fora });
  await page.getByRole("link", { name: "Configurações" }).click();
  await page.getByLabel(/Limite de CPU/).fill("125");
  await botao(page, "Salvar rascunho").click();
  await expect(page.getByText(/Há um rascunho salvo/)).toBeVisible();
  return r;
}

async function falharLeitura(page: Page) {
  let falhou = false;
  await page.route(/\/draft$/, (route) => {
    if (falhou || route.request().method() !== "GET") return route.fallback();
    falhou = true;
    return route.abort("failed");
  });
}

test("QA7 R2 • a revisão criada e não aplicada consumiu o rascunho", async ({ page }) => {
  await rascunho(page, true);
  await botao(page, "Publicar").click();
  await falharLeitura(page);
  await confirmar(page).click();
  await expect(page.getByText(/Não deu para ler o rascunho/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Abrir Revisões para aplicar de novo" })).toBeVisible();
  await botao(page, "Atualizar").click();
  await expect(page.getByText(/Estes são os valores da revisão 2/)).toBeVisible();
  await expect(page.getByText("Rascunho salvo.", { exact: true })).toHaveCount(0);
});

test("QA7 R3 • após conflito sem prévia e falha de leitura, a janela não publica dados velhos", async ({
  page,
}) => {
  const r = await rascunho(page);
  await botao(page, "Publicar").click();
  await expect(confirmar(page)).toBeEnabled();
  r.publicarPorFora({ cpuPercent: 150 });
  r.editarPorFora({ cpuPercent: 180 });
  await falharLeitura(page);
  const res = page.waitForResponse((req) => req.url().endsWith("/draft/publish") && req.status() === 409);
  await confirmar(page).click();
  await res;
  await expect(page.getByText(/Não deu para ler o rascunho/)).toBeVisible();
  await page.waitForLoadState("networkidle");
  if (await janela(page).isVisible()) {
    await expect(confirmar(page)).toBeDisabled();
    await janela(page).getByRole("button", { name: "Cancelar" }).click();
  }
  await botao(page, "Atualizar").click();
  await expect(page.getByLabel(/Limite de CPU/)).toHaveValue("180");
});

test("QA7 R4 • Atualizar após descartar não repete a exclusão", async ({ page }) => {
  await rascunho(page);
  let exclusoes = 0;
  page.on("request", (req) => {
    if (req.method() === "DELETE" && req.url().endsWith("/draft")) exclusoes++;
  });
  await falharLeitura(page);
  page.once("dialog", (d) => d.accept());
  await botao(page, "Descartar").click();
  await expect(page.getByText(/Não deu para ler o rascunho/)).toBeVisible();
  await expect(botao(page, "Publicar")).toHaveCount(0);
  await expect(botao(page, "Descartar")).toHaveCount(0);
  await expect(page.getByLabel(/Limite de CPU/)).toBeDisabled();
  await botao(page, "Atualizar").click();
  await expect(page.getByLabel(/Limite de CPU/)).toBeEnabled();
  await expect(page.getByText(/Estes são os valores da revisão 1/)).toBeVisible();
  expect(exclusoes).toBe(1);
});
