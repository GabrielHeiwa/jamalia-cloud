import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir, id } from "./servidor";

// Issue #64: com a API parada (nem erro, nem resposta), as telas ficavam só carregando, sem aviso. Agora,
// em 15 s, a leitura vira o aviso "A API não respondeu" com "Tentar de novo", e a tela volta sozinha quando
// a API responde, também nas telas que leem uma vez só. As ações (POST) continuam sem limite de tempo.

const esperar = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const aviso = (page: Page) =>
  page.getByRole("alert").filter({ hasText: "A API não respondeu em 15 segundos." });
/** 15 s do limite, com folga para a leitura que começou depois. */
const ate = { timeout: 25_000 };

/**
 * As leituras (GET) de `rota` ficam sem resposta, como a API parada. Depois de `soltar()`, as novas seguem
 * para as respostas falsas registradas antes.
 */
async function prender(page: Page, rota: string | RegExp) {
  let presa = true;
  await page.route(rota, (route) => {
    if (!presa || route.request().method() !== "GET") return route.fallback();
    // Sem fulfill nem fallback: o pedido fica aberto, sem resposta.
  });
  return () => {
    presa = false;
  };
}

test("API sem responder • a lista de servidores (lê a cada 5 s) avisa e volta sozinha", async ({ page }) => {
  test.setTimeout(60_000);
  const primeira = page.waitForResponse((r) => r.url().endsWith(`/api/v1/servers/${id}`));
  await abrir(page);
  const servidor = await (await primeira).json();
  await page.route("**/api/v1/servers", (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: { servers: [servidor] } }) : route.fallback(),
  );
  const soltar = await prender(page, "**/api/v1/servers");
  await page.goto("/servidores");
  await expect(page.getByRole("status", { name: "Carregando" })).toBeVisible();
  await expect(aviso(page)).toBeVisible(ate);
  await expect(page.getByRole("button", { name: "Tentar de novo" })).toBeVisible();
  await expect(page.getByRole("status", { name: "Carregando" })).toHaveCount(0);
  soltar();
  await expect(page.getByTestId("servidor")).toHaveCount(1, { timeout: 10_000 });
  await expect(aviso(page)).toHaveCount(0);
});

test("API sem responder • Revisões (lê uma vez só) avisa e volta sozinha quando a API responde", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await abrir(page);
  await revisoesFalsas(page);
  const soltar = await prender(page, /\/revisions$/);
  await page.getByRole("link", { name: "Revisões", exact: true }).click();
  await expect(aviso(page)).toBeVisible(ate);
  soltar();
  // Sem tocar em "Tentar de novo": a tela tenta sozinha 5 s depois da falha.
  await expect(page.getByText("Revisão 1", { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(aviso(page)).toHaveCount(0);
});

test("API sem responder • a entrada no painel avisa e abre sozinha quando a API responde", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await abrir(page);
  const soltar = await prender(page, "**/api/v1/auth/me");
  await page.reload();
  await expect(aviso(page)).toBeVisible(ate);
  // No celular, o texto do aviso quebra linha e "Tentar de novo" fica numa linha só. A altura do botão é
  // fixa (36 px), então a prova conta as linhas do texto dentro dele.
  await page.setViewportSize({ width: 390, height: 844 });
  const linhasDoBotao = await page.getByRole("button", { name: "Tentar de novo" }).evaluate((botao) => {
    const texto = document.createRange();
    texto.selectNodeContents(botao);
    return new Set([...texto.getClientRects()].map((r) => Math.round(r.top))).size;
  });
  expect(linhasDoBotao).toBe(1);
  soltar();
  // Sem tocar em "Tentar de novo": a entrada tenta sozinha 5 s depois da falha, com o aviso na tela.
  await expect(aviso(page)).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Vale do Cedro" })).toBeVisible({
    timeout: 10_000,
  });
  await expect(aviso(page)).toHaveCount(0);
});

test("API sem responder • Tentar de novo lê na hora, sem esperar a próxima tentativa", async ({ page }) => {
  test.setTimeout(60_000);
  await abrir(page);
  await revisoesFalsas(page);
  const soltar = await prender(page, /\/revisions$/);
  await page.getByRole("link", { name: "Revisões", exact: true }).click();
  await expect(aviso(page)).toBeVisible(ate);
  soltar();
  await page.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(page.getByText("Revisão 1", { exact: true })).toBeVisible({ timeout: 2_000 });
});

// Guarda: já passava antes; o limite novo não pode cortar uma ação lenta.
test("API sem responder • uma ação que leva mais de 15 s (Desligar) não vira erro", async ({ page }) => {
  test.setTimeout(60_000);
  const primeira = page.waitForResponse((r) => r.url().endsWith(`/api/v1/servers/${id}`));
  await abrir(page);
  const servidor = await (await primeira).json();
  let state = "running";
  await page.route(`**/api/v1/servers/${id}`, (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: { ...servidor, state } }) : route.fallback(),
  );
  await page.route(`**/api/v1/servers/${id}/power`, async (route) => {
    await esperar(17_000);
    state = "offline";
    await route.fulfill({ status: 204 }).catch(() => undefined);
  });
  const pedido = page.waitForResponse((r) => r.url().endsWith("/power"), ate);
  await page.getByRole("button", { name: "Desligar", exact: true }).click();
  expect((await pedido).status()).toBe(204);
  await expect(page.locator("h1 + .status")).toHaveText("Desligado", { timeout: 10_000 });
  // O aviso de erro da tela (o alerta vazio do Next, que anuncia a troca de página, não conta).
  await expect(page.locator(".notice-error")).toHaveCount(0);
});
