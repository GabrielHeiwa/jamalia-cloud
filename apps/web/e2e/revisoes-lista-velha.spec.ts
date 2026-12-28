import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir } from "./servidor";

// Depois de qualquer ação que muda o servidor, a tela não mostra sucesso, aviso, selo "No servidor"
// nem botão ativo com base na lista de antes. Se a leitura seguinte falha, ela só oferece ler de novo.
const botao = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const pendencia = "A revisão 2 foi publicada, mas ainda não chegou ao servidor.";
const linha = (page: Page, n: number) =>
  page.getByRole("row").filter({ has: page.getByText(`Revisão ${n}`, { exact: true }) });

/** Segura a próxima leitura (GET) da rota; `soltar(true)` faz ela falhar, `soltar(false)` deixa seguir. */
async function segurar(page: Page, rota: RegExp) {
  let chegou = 0;
  let soltar: (falhar: boolean) => void = () => {};
  const espera = new Promise<boolean>((pronto) => {
    soltar = pronto;
  });
  await page.route(rota, async (route) => {
    if (route.request().method() !== "GET" || chegou++) return route.fallback();
    return (await espera) ? route.abort("failed") : route.fallback();
  });
  return { chegou: () => expect.poll(() => chegou).toBeGreaterThan(0), soltar };
}

function contar(page: Page, fim: string) {
  let pedidos = 0;
  page.on("request", (req) => {
    if (req.method() !== "GET" && req.url().endsWith(fim)) pedidos++;
  });
  return () => pedidos;
}

async function pendente(page: Page) {
  await abrir(page);
  const revisoes = await revisoesFalsas(page, { maquinaFora: true });
  revisoes.publicarPorFora({ cpuPercent: 125 });
  await page.getByRole("link", { name: "Revisões", exact: true }).click();
  await expect(page.getByText(pendencia)).toBeVisible();
}

test("aplicar de novo: o sucesso só aparece com a lista nova", async ({ page }) => {
  await pendente(page);
  const lista = await segurar(page, /\/revisions$/);
  await botao(page, "Aplicar de novo").click();
  await lista.chegou();
  await expect(page.getByRole("status")).toContainText("Aplicando a revisão 2 no servidor.");
  await expect(botao(page, "Aplicar de novo")).toBeDisabled();
  await expect(page.getByText(/Revisão 2 aplicada/)).toHaveCount(0);
  await expect(page.getByText(pendencia)).toHaveCount(0);
  lista.soltar(false);
  await expect(page.getByText(/^Revisão 2 aplicada\./)).toBeVisible();
  await expect(linha(page, 2)).toContainText("No servidor");
});

test("confirmar a prévia nova com a leitura falhando: sucesso, sem pendência, e ler de novo", async ({
  page,
}) => {
  await pendente(page);
  const aplicacoes = contar(page, "/revisions/apply");
  let primeira = true;
  await page.route("**/revisions/apply", (route) => {
    if (!primeira) return route.fallback();
    primeira = false;
    return route.fulfill({
      status: 409,
      json: {
        error: "previa_desatualizada",
        message: "Confira a prévia.",
        preview: {
          changes: [{ kind: "setting", key: "cpuPercent", change: "changed", from: null, to: 125 }],
          needs: "live",
          reasons: [],
          downgrade: false,
          baseRevision: 2,
          version: "nova",
        },
      },
    });
  });
  await botao(page, "Aplicar de novo").click();
  const dialogo = page.getByRole("dialog");
  await expect(dialogo).toBeVisible();
  const lista = await segurar(page, /\/revisions$/);
  await dialogo.getByRole("button", { name: "Aplicar a revisão 2" }).click();
  await lista.chegou();
  await expect(dialogo).toHaveCount(0);
  await expect(botao(page, "Aplicar de novo")).toBeDisabled();
  lista.soltar(true);
  await expect(page.getByText(/^Revisão 2 aplicada\./)).toBeVisible();
  await expect(botao(page, "Atualizar a lista")).toBeEnabled();
  await expect(page.getByText(pendencia)).toHaveCount(0);
  await expect(botao(page, "Aplicar de novo")).toHaveCount(0);
  await expect(page.getByText("No servidor", { exact: true })).toHaveCount(0);
  await expect(page.locator(".notice-error")).toHaveCount(0);
  await botao(page, "Atualizar a lista").click();
  await expect(linha(page, 2)).toContainText("No servidor");
  await expect(botao(page, "Atualizar a lista")).toHaveCount(0);
  expect(aplicacoes()).toBe(2);
});

test("voltar com a leitura falhando: a revisão antiga perde o selo e Voltar trava", async ({ page }) => {
  await abrir(page);
  const revisoes = await revisoesFalsas(page);
  revisoes.publicarPorFora({ cpuPercent: 125 });
  await page.getByRole("link", { name: "Revisões", exact: true }).click();
  await expect(linha(page, 2)).toContainText("No servidor");
  const restauracoes = contar(page, "/revisions/1/restore");
  await linha(page, 1).getByRole("button", { name: "Ver" }).click();
  await botao(page, "Voltar para esta").click();
  const lista = await segurar(page, /\/revisions$/);
  await page.getByRole("dialog").getByRole("button", { name: "Voltar para a revisão 1" }).click();
  await lista.chegou();
  await expect(page.getByRole("status")).toContainText("Atualizando a lista de revisões.");
  await expect(page.getByText("No servidor", { exact: true })).toHaveCount(0);
  await expect(botao(page, "Voltar para esta")).toBeDisabled();
  lista.soltar(true);
  await expect(page.getByText(/a revisão 3 usa as configurações da revisão 1/)).toBeVisible();
  await expect(botao(page, "Atualizar a lista")).toBeVisible();
  await expect(page.getByText("No servidor", { exact: true })).toHaveCount(0);
  await expect(botao(page, "Voltar para esta")).toBeDisabled();
  await botao(page, "Atualizar a lista").click();
  await expect(linha(page, 3)).toContainText("No servidor");
  await expect(linha(page, 2)).not.toContainText("No servidor");
  await expect(botao(page, "Voltar para esta")).toBeEnabled();
  expect(restauracoes()).toBe(1);
});

test("publicar com a leitura falhando: nada do rascunho velho fica ativo", async ({ page }) => {
  await abrir(page);
  await revisoesFalsas(page);
  await page.getByRole("link", { name: "Configurações" }).click();
  await page.getByLabel("Valor de max-players").fill("12");
  await botao(page, "Salvar rascunho").click();
  await expect(page.getByText(/Há um rascunho salvo/)).toBeVisible();
  const publicacoes = contar(page, "/draft/publish");
  await botao(page, "Publicar").click();
  const rascunho = await segurar(page, /\/draft$/);
  await page.getByRole("dialog").getByRole("button", { name: "Publicar" }).click();
  await rascunho.chegou();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(/Há um rascunho salvo/)).toHaveCount(0);
  await expect(botao(page, "Publicar")).toHaveCount(0);
  await expect(page.getByLabel("Valor de max-players")).toBeDisabled();
  rascunho.soltar(true);
  await expect(page.getByText(/^Publicado como revisão 2\./)).toBeVisible();
  await expect(page.getByText(/Não deu para ler o rascunho/)).toBeVisible();
  await expect(page.getByText(/Há um rascunho salvo/)).toHaveCount(0);
  await expect(page.getByLabel("Valor de max-players")).toBeDisabled();
  await botao(page, "Atualizar").click();
  await expect(page.getByText("Estes são os valores da revisão 2")).toBeVisible();
  await expect(page.getByLabel("Valor de max-players")).toBeEnabled();
  await expect(page.getByText(/Não deu para ler o rascunho/)).toHaveCount(0);
  expect(publicacoes()).toBe(1);
});

test("salvar com a leitura falhando: some o aviso velho de que o servidor ainda usa a revisão 1", async ({
  page,
}) => {
  await abrir(page);
  const revisoes = await revisoesFalsas(page, { maquinaFora: true });
  revisoes.publicarPorFora({ cpuPercent: 125 });
  await page.getByRole("link", { name: "Configurações" }).click();
  const antigo = page.getByText("O servidor ainda usa a revisão 1: a 2 não chegou a ele.");
  await expect(antigo).toBeVisible();
  revisoes.aplicarPorFora();
  const rascunho = await segurar(page, /\/draft$/);
  await page.getByLabel("Valor de max-players").fill("12");
  await botao(page, "Salvar rascunho").click();
  await rascunho.chegou();
  await expect(antigo).toHaveCount(0);
  rascunho.soltar(true);
  await expect(page.getByText(/Não deu para ler o rascunho/)).toBeVisible();
  await expect(antigo).toHaveCount(0);
  await botao(page, "Atualizar").click();
  await expect(page.getByText(/Há um rascunho salvo/)).toBeVisible();
  await expect(antigo).toHaveCount(0);
});
