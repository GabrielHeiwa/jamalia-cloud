import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir, id } from "./servidor";

// Leituras lentas e fora de ordem. Uma resposta só pode ser ignorada quando uma leitura começada depois
// dela já mudou a tela; uma leitura que só começou não conta. Com a máquina sem responder, a API espera
// uns 3 s por ela, e a página do servidor lê a cada 2 s.

const esperar = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const botao = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const estado = (page: Page) => page.locator("h1 + .status");
const falha = { status: 500, json: { error: "erro_interno", message: "A leitura falhou." } };

/** A página do servidor aberta, com a leitura dele levando `atraso` ms. Desligar desliga na API falsa. */
async function servidorLento(page: Page) {
  const primeira = page.waitForResponse((r) => r.url().endsWith(`/api/v1/servers/${id}`));
  await abrir(page);
  const servidor = await (await primeira).json();
  const api = { state: "running", atraso: 0 };
  await page.route(`**/api/v1/servers/${id}`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    // O estado de quando a API leu, entregue depois do atraso.
    const resposta = { ...servidor, state: api.state };
    await esperar(api.atraso);
    await route.fulfill({ json: resposta }).catch(() => undefined);
  });
  await page.route(`**/api/v1/servers/${id}/power`, (route) => {
    api.state = "offline";
    return route.fulfill({ status: 204 });
  });
  return { api, servidor };
}

test("leitura lenta • com a resposta levando 3 s e a tela lendo a cada 2 s, a página do servidor abre", async ({
  page,
}) => {
  const { api } = await servidorLento(page);
  api.atraso = 3_000;
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Vale do Cedro" })).toBeVisible({
    timeout: 10_000,
  });
  await expect(estado(page)).toHaveText("Ligado");
});

test("leitura lenta • Desligar com a resposta levando 3 s: a tela mostra Desligado e Ligar volta", async ({
  page,
}) => {
  const { api } = await servidorLento(page);
  await expect(estado(page)).toHaveText("Ligado");
  api.atraso = 3_000;
  await botao(page, "Desligar").click();
  await expect(estado(page)).toHaveText("Desligado", { timeout: 10_000 });
  await expect(botao(page, "Ligar")).toBeEnabled();
});

test("leitura lenta • a lista de servidores com a resposta levando 5,6 s (lê a cada 5 s) mostra as linhas", async ({
  page,
}) => {
  const { servidor } = await servidorLento(page);
  await page.route("**/api/v1/servers", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await esperar(5_600);
    await route.fulfill({ json: { servers: [servidor] } }).catch(() => undefined);
  });
  await page.goto("/servidores");
  await expect(page.getByTestId("servidor")).toHaveCount(1, { timeout: 15_000 });
});

test("leitura lenta • a lista de servidores com a resposta falhando depois de 5,6 s mostra o erro, sem as barras de carregando", async ({
  page,
}) => {
  await abrir(page);
  await page.route("**/api/v1/servers", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await esperar(5_600);
    await route.fulfill(falha).catch(() => undefined);
  });
  await page.goto("/servidores");
  await expect(page.getByRole("alert").filter({ hasText: "A leitura falhou." })).toBeVisible({
    timeout: 15_000,
  });
  // Cada resposta chega com a leitura seguinte já começada: a que terminou tira o carregando mesmo assim.
  await expect(page.getByRole("status", { name: "Carregando" })).toHaveCount(0);
});

const rev = (number: number) => ({
  number,
  author: "dono",
  createdAt: "2026-12-20T12:00:00.000Z",
  note: null,
  restoredFrom: null,
  commit: `c${number}`,
});
const listaVelha = { json: { currentRevision: 3, appliedRevision: 1, revisions: [rev(3), rev(2), rev(1)] } };

/**
 * Como no QA7 R1: a revisão 3 está pendente e Aplicar de novo recebe 409 com a prévia nova.
 * `vezes` diz quantos pedidos de aplicar recebem o 409 antes de a API falsa aplicar.
 */
async function aplicarCom409(page: Page, vezes = 1) {
  await abrir(page);
  const r = await revisoesFalsas(page, { maquinaFora: true });
  r.publicarPorFora({ cpuPercent: 125 });
  await page.getByRole("link", { name: "Revisões", exact: true }).click();
  const aplicar = botao(page, "Aplicar de novo");
  await expect(aplicar).toBeEnabled();
  r.publicarPorFora({ cpuPercent: 150 });
  let pedidos = 0;
  await page.route("**/revisions/apply", (route) => {
    if (++pedidos > vezes) return route.fallback();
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
  return { aplicar, pedidos: () => pedidos };
}

/**
 * A lista lida depois do 409 fica presa e só chega depois da lista da confirmação.
 * `presa` é o que a lista antiga traz; `nova`, como termina a leitura feita depois de aplicar.
 */
async function listaAntigaDepois(page: Page, presa: "velha" | "falha", nova: "ok" | "falha") {
  const { aplicar, pedidos } = await aplicarCom409(page);
  let leituras = 0;
  let soltar = () => {};
  const espera = new Promise<void>((ok) => {
    soltar = ok;
  });
  await page.route(/\/revisions$/, async (route) => {
    const n = ++leituras;
    if (n === 2 && nova === "falha") return route.fulfill(falha);
    if (n !== 1) return route.fallback();
    await espera;
    await route.fulfill(presa === "falha" ? falha : listaVelha);
  });
  const alvo = page.getByRole("dialog").getByRole("button", { name: "Aplicar a revisão 3" });
  try {
    await aplicar.click();
    await expect(alvo).toBeEnabled();
    await expect.poll(() => leituras).toBe(1);
    await alvo.click();
    await expect.poll(pedidos).toBe(2);
    await expect.poll(() => leituras).toBe(2);
    await expect(page.getByText(/^Revisão 3 aplicada\./)).toBeVisible();
  } finally {
    soltar();
  }
  await page.waitForLoadState("networkidle");
  return aplicar;
}

const listaFalhou = (page: Page) => page.getByText("Não deu para ler a lista de revisões depois da mudança");

test("leitura fora de ordem • a lista antiga que falha depois da nova não marca a lista como falha", async ({
  page,
}) => {
  await listaAntigaDepois(page, "falha", "ok");
  const linha = page.getByRole("row").filter({ has: page.getByText("Revisão 3", { exact: true }) });
  await expect(linha).toContainText("No servidor");
  await expect(page.getByText(/^Revisão 3 aplicada\./)).toBeVisible();
  await expect(listaFalhou(page)).toHaveCount(0);
});

test("leitura fora de ordem • com a leitura nova falhando, a lista antiga que chega depois não volta", async ({
  page,
}) => {
  const aplicar = await listaAntigaDepois(page, "velha", "falha");
  await expect(listaFalhou(page)).toBeVisible();
  await expect(aplicar).toHaveCount(0);
  await expect(page.getByText(/ainda não chegou ao servidor/)).toHaveCount(0);
  await expect(page.getByText("No servidor", { exact: true })).toHaveCount(0);
});

test("leitura fora de ordem • a lista antiga que chega antes da nova não destrava Aplicar de novo", async ({
  page,
}) => {
  const { aplicar, pedidos } = await aplicarCom409(page);
  let leituras = 0;
  let entregues = 0;
  const soltar: (() => void)[] = [];
  const esperas = [0, 1].map(
    (i) =>
      new Promise<void>((ok) => {
        soltar[i] = ok;
      }),
  );
  // As duas leituras ficam presas: a de depois do 409 (velha) chega primeiro, com a da confirmação ainda a caminho.
  await page.route(/\/revisions$/, async (route) => {
    const n = ++leituras;
    if (n > 2) return route.fallback();
    await esperas[n - 1];
    if (n === 1) await route.fulfill(listaVelha);
    else await route.fallback();
    entregues++;
  });
  const alvo = page.getByRole("dialog").getByRole("button", { name: "Aplicar a revisão 3" });
  try {
    await aplicar.click();
    await expect(alvo).toBeEnabled();
    await expect.poll(() => leituras).toBe(1);
    await alvo.click();
    await expect.poll(pedidos).toBe(2);
    await expect.poll(() => leituras).toBe(2);
    soltar[0]?.();
    await expect.poll(() => entregues).toBe(1);
    // A primeira ação terminou com a lista velha, e a nova ainda não chegou: nada de aviso de pendência
    // nem Aplicar de novo para clicar.
    await expect(page.getByText(/^Aplicando a revisão 3/)).toHaveCount(0);
    await expect(page.getByText("Atualizando a lista de revisões.")).toBeVisible();
    await expect(page.getByText(/ainda não chegou ao servidor/)).toHaveCount(0);
    await expect(aplicar).toHaveCount(0);
  } finally {
    for (const s of soltar) s();
  }
  await page.waitForLoadState("networkidle");
  const linha = page.getByRole("row").filter({ has: page.getByText("Revisão 3", { exact: true }) });
  await expect(linha).toContainText("No servidor");
  await expect(page.getByText(/^Revisão 3 aplicada\./)).toBeVisible();
  await expect(aplicar).toHaveCount(0);
  expect(pedidos()).toBe(2);
});

/**
 * Aplicar de novo recebe 409 duas vezes. A lista lida depois do primeiro fica presa; a janela relê a
 * lista depois do segundo, e essa leitura entra antes. A lista presa chega por último e é ignorada:
 * quem esperava por ela (a ação) recebe o resultado da leitura que entrou.
 */
async function leituraIgnorada(page: Page, presa: "ok" | "falha", nova: "ok" | "falha") {
  const { aplicar, pedidos } = await aplicarCom409(page, 2);
  let leituras = 0;
  let soltar = () => {};
  const espera = new Promise<void>((ok) => {
    soltar = ok;
  });
  await page.route(/\/revisions$/, async (route) => {
    const n = ++leituras;
    if (n === 1) {
      await espera;
      return presa === "falha" ? route.fulfill(falha) : route.fallback();
    }
    if (n === 2 && nova === "falha") return route.fulfill(falha);
    return route.fallback();
  });
  const dialogo = page.getByRole("dialog");
  try {
    await aplicar.click();
    const alvo = dialogo.getByRole("button", { name: "Aplicar a revisão 3" });
    await expect(alvo).toBeEnabled();
    await expect.poll(() => leituras).toBe(1);
    await alvo.click();
    await expect(dialogo.getByText(/^Algo mudou depois que você abriu esta janela/)).toBeVisible();
    expect(leituras).toBe(2);
  } finally {
    soltar();
  }
  await page.waitForLoadState("networkidle");
  await dialogo.getByRole("button", { name: "Cancelar" }).click();
  await expect(dialogo).toHaveCount(0);
  expect(pedidos()).toBe(2);
  return aplicar;
}

test("leitura ignorada • com a leitura que entrou falhando, a lista fica como não lida", async ({ page }) => {
  const aplicar = await leituraIgnorada(page, "ok", "falha");
  await expect(listaFalhou(page)).toBeVisible();
  await expect(aplicar).toHaveCount(0);
});

test("leitura ignorada • com a leitura que entrou dando certo, a lista fica em dia", async ({ page }) => {
  const aplicar = await leituraIgnorada(page, "falha", "ok");
  await expect(listaFalhou(page)).toHaveCount(0);
  await expect(page.getByText("A revisão 3 foi publicada, mas ainda não chegou ao servidor.")).toBeVisible();
  await expect(aplicar).toBeEnabled();
});
