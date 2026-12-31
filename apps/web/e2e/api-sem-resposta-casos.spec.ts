import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir } from "./servidor";

// Issue #64, segunda rodada: os casos que a revisão achou fora do teste. O prazo de 15 s (nem antes, nem
// muito depois), o corpo que para no meio, a queda de rede que volta sozinha, o erro comum que não
// repete e a entrada no painel, em que a resposta atrasada de uma leitura anterior não pode mudar a tela.

const tentar = (page: Page) => page.getByRole("button", { name: "Tentar de novo" });
const revisao1 = (page: Page) => page.getByText("Revisão 1", { exact: true });
const revisoes = /\/revisions$/;

/** Uma leitura presa até `soltar()`. */
function presa() {
  let soltar = () => {};
  const solta = new Promise<void>((ok) => {
    soltar = ok;
  });
  return { solta, soltar };
}

test("o aviso de sem resposta chega aos 15 s, não antes, e a tela tenta de novo sozinha", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await abrir(page);
  await revisoesFalsas(page);
  let inicio = 0;
  let vezes = 0;
  let parada = true;
  await page.route(revisoes, (route) => {
    inicio ||= Date.now();
    vezes++;
    if (!parada) return route.fallback();
    // Sem resposta: o pedido fica aberto.
  });
  await page.getByRole("link", { name: "Revisões", exact: true }).click();
  await expect(tentar(page)).toBeVisible({ timeout: 20_000 });
  const tempo = Date.now() - inicio;
  expect(tempo).toBeGreaterThanOrEqual(14_800);
  expect(tempo).toBeLessThan(18_000);
  await expect(page.locator(".notice-error")).toContainText("A API não respondeu em 15 segundos.");
  // A tentativa sozinha sai 5 s depois; Tentar de novo lê na hora.
  await expect.poll(() => vezes, { timeout: 7_000 }).toBe(2);
  parada = false;
  await tentar(page).click();
  await expect(revisao1(page)).toBeVisible({ timeout: 2_400 });
  await expect(tentar(page)).toHaveCount(0);
});

test("cabeçalho que chega sem o resto do corpo vira o aviso de sem resposta, não uma lista vazia", async ({
  page,
}) => {
  test.setTimeout(60_000);
  // Um servidor que manda o cabeçalho e o começo do JSON, e não termina.
  const parado = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.write('{"revisions":');
  });
  await new Promise<void>((ok) => parado.listen(0, "127.0.0.1", ok));
  const porta = (parado.address() as AddressInfo).port;
  try {
    await abrir(page);
    await revisoesFalsas(page);
    let vezes = 0;
    await page.route(revisoes, (route) =>
      ++vezes === 1 ? route.continue({ url: `http://127.0.0.1:${porta}/parado` }) : route.fallback(),
    );
    await page.getByRole("link", { name: "Revisões", exact: true }).click();
    await expect(page.locator(".notice-error")).toContainText("A API não respondeu em 15 segundos.", {
      timeout: 20_000,
    });
    await expect(revisao1(page)).toBeVisible({ timeout: 8_000 });
  } finally {
    parado.closeAllConnections();
    parado.close();
  }
});

test("sem conexão, Revisões avisa e volta sozinha, sem rolagem lateral, e segue depois de voltar e recarregar", async ({
  page,
}) => {
  await abrir(page);
  await revisoesFalsas(page);
  let vezes = 0;
  await page.route(revisoes, (route) =>
    ++vezes === 1 ? route.abort("internetdisconnected") : route.fallback(),
  );
  await page.getByRole("link", { name: "Revisões", exact: true }).click();
  await expect(page.locator(".notice-error")).toContainText("Não foi possível falar com o painel.");
  for (const width of [320, 390, 761, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await expect(tentar(page)).toBeInViewport({ ratio: 1 });
  }
  // Sem tocar em Tentar de novo.
  await expect(revisao1(page)).toBeVisible({ timeout: 8_000 });
  expect(vezes).toBe(2);
  await page.goBack();
  await expect(page).not.toHaveURL(/\/revisoes$/);
  await page.goForward();
  await expect(revisao1(page)).toBeVisible();
  await page.reload();
  await expect(revisao1(page)).toBeVisible();
});

test("erro comum (500) mostra o texto da API como texto e não repete sozinho", async ({ page }) => {
  await abrir(page);
  await revisoesFalsas(page);
  let vezes = 0;
  await page.route(revisoes, (route) =>
    ++vezes === 1
      ? route.fulfill({ status: 500, json: { error: "comum", message: "<mensagem> & ç" } })
      : route.fallback(),
  );
  await page.getByRole("link", { name: "Revisões", exact: true }).click();
  await expect(page.locator(".notice-error")).toContainText("<mensagem> & ç");
  await expect(page.locator("mensagem")).toHaveCount(0);
  await page.waitForTimeout(5_600);
  expect(vezes).toBe(1);
  await tentar(page).click();
  await expect(revisao1(page)).toBeVisible();
});

test("entrada sem conexão: o aviso e Tentar de novo cabem na tela do celular ao computador", async ({
  page,
}) => {
  await abrir(page);
  await page.route("**/api/v1/auth/me", (route) => route.abort("internetdisconnected"));
  await page.reload();
  await expect(tentar(page)).toBeVisible();
  for (const width of [320, 360, 390, 800]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await expect(tentar(page)).toBeInViewport({ ratio: 1 });
  }
});

for (const antiga of ["401", "rede"] as const)
  test(`entrada: a ${antiga === "401" ? "sessão vencida (401)" : "falha de rede"} atrasada da tentativa automática não muda a tela depois de Tentar de novo`, async ({
    page,
  }) => {
    await abrir(page);
    await page.route("**/api/v1/servers", (route) => route.fulfill({ json: { servers: [] } }));
    const { solta, soltar } = presa();
    let vezes = 0;
    await page.route("**/api/v1/auth/me", async (route) => {
      vezes++;
      if (vezes === 1) return route.abort("internetdisconnected");
      if (vezes > 2) return route.fallback();
      // A 2ª, a automática, só responde depois que a pessoa já entrou e começou a digitar.
      await solta;
      if (antiga === "rede") return route.abort("internetdisconnected").catch(() => {});
      return route
        .fulfill({ status: 401, json: { error: "sessao", message: "Sessão antiga" } })
        .catch(() => {});
    });
    await page.reload();
    await expect(tentar(page)).toBeVisible();
    await expect.poll(() => vezes, { timeout: 8_000 }).toBe(2);
    await tentar(page).click();
    await expect(page.getByRole("heading", { level: 1, name: "Vale do Cedro" })).toBeVisible();
    await page.getByRole("link", { name: "Jogadores" }).click();
    const campo = page.getByLabel("Nome no Minecraft");
    await campo.fill("Lua_07");
    soltar();
    // Mais que os 5 s da tentativa automática: a falha antiga não agenda outra leitura.
    await page.waitForTimeout(antiga === "rede" ? 6_200 : 2_600);
    await expect(page).toHaveURL(/\/jogadores$/);
    await expect(campo).toHaveValue("Lua_07");
    expect(vezes).toBe(3);
  });

test("a tela de entrar não tenta sozinha: espera Tentar de novo", async ({ page }) => {
  let vezes = 0;
  await page.route("**/api/v1/auth/me", (route) => {
    vezes++;
    return route.abort("internetdisconnected");
  });
  await page.goto("/entrar");
  await expect(tentar(page)).toBeVisible();
  await page.waitForTimeout(6_800);
  expect(vezes).toBe(1);
  await tentar(page).click();
  await expect.poll(() => vezes).toBe(2);
  await expect(tentar(page)).toBeVisible();
});
