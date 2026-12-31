import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir, fotos } from "./servidor";

// Com muitas revisões, Ver abria a configuração embaixo da tabela inteira, fora da tela, e parecia que
// o botão não fazia nada. Agora ela abre logo abaixo da linha clicada.
const linha = (page: Page, n: number) =>
  page.getByRole("row").filter({ has: page.getByText(`Revisão ${n}`, { exact: true }) });
const titulo = (page: Page, n: number) => page.getByRole("heading", { name: `Revisão ${n}`, exact: true });
const ver = (page: Page, n: number) => linha(page, n).getByRole("button", { name: "Ver", exact: true });

/** Revisões 1 a 40: a 40 fica no topo da lista e a 1 no fim. */
async function abrirComMuitas(page: Page, properties?: Record<string, string>) {
  await abrir(page);
  const falso = await revisoesFalsas(page);
  for (let n = 2; n <= 40; n++)
    falso.publicarPorFora({ memoryMb: 1024 + n, ...(properties && { properties }) });
  await page.getByRole("link", { name: "Revisões" }).click();
  await expect(linha(page, 1)).toContainText("Estado do servidor ao ativar as revisões");
}

/** Número da revisão da linha logo acima da configuração aberta. */
const linhaDeCima = (page: Page, n: number) =>
  titulo(page, n).evaluate(
    (el) => el.closest("tr")?.previousElementSibling?.querySelector("strong")?.textContent ?? "",
  );

/** Deixa a linha encostada no fim da tela: sem rolar, a configuração abriria inteira abaixo dela. */
async function naBeiraDeBaixo(page: Page, n: number) {
  await linha(page, n).evaluate((tr) =>
    window.scrollBy({ top: tr.getBoundingClientRect().bottom - window.innerHeight + 2, behavior: "instant" }),
  );
  await expect(ver(page, n)).toBeInViewport({ ratio: 1 });
}

/** A linha clicada (com o Fechar) e o título da configuração inteiros na tela e abaixo da barra do topo. */
async function tituloAVista(page: Page, n: number) {
  await expect(titulo(page, n)).toBeVisible();
  // Com a configuração aberta, a linha dela também tem o texto "Revisão N"; a da revisão vem antes.
  const daRevisao = linha(page, n).first();
  // A rolagem é suave: mede só depois que ela para, senão pega o título no meio do caminho.
  await expect
    .poll(async () => {
      const antes = await page.evaluate(() => window.scrollY);
      await page.waitForTimeout(200);
      return antes === (await page.evaluate(() => window.scrollY));
    })
    .toBe(true);
  const barra = await page.getByRole("banner").boundingBox();
  const fimDaBarra = (barra?.y ?? 0) + (barra?.height ?? 0);
  for (const alvo of [daRevisao, titulo(page, n)]) {
    await expect(alvo).toBeInViewport({ ratio: 1 });
    expect((await alvo.boundingBox())?.y ?? 0).toBeGreaterThanOrEqual(fimDaBarra);
  }
}

test("Ver abre a configuração logo abaixo da linha, sem sair da tela, e Fechar esconde", async ({ page }) => {
  await abrirComMuitas(page);
  await naBeiraDeBaixo(page, 30);
  await ver(page, 30).click();
  await tituloAVista(page, 30);
  await expect(page.getByRole("button", { name: "Voltar para esta" })).toBeInViewport({ ratio: 1 });
  expect(await linhaDeCima(page, 30)).toBe("Revisão 30");
  await expect(
    page
      .locator("dt")
      .filter({ hasText: /^Memória$/ })
      .locator("xpath=following-sibling::dd[1]"),
  ).toHaveText("1.054 MiB");
  const fechar = linha(page, 30).getByRole("button", { name: "Fechar", exact: true });
  await expect(fechar).toHaveAttribute("aria-expanded", "true");
  await fotos(page, "64-ver-na-linha");

  // Outra revisão: a de antes fecha, só uma fica aberta.
  await page.setViewportSize({ width: 1280, height: 800 });
  await ver(page, 5).click();
  await expect(titulo(page, 5)).toBeInViewport();
  expect(await linhaDeCima(page, 5)).toBe("Revisão 5");
  await expect(titulo(page, 30)).toHaveCount(0);

  await linha(page, 5).getByRole("button", { name: "Fechar", exact: true }).click();
  await expect(titulo(page, 5)).toHaveCount(0);
  await expect(ver(page, 5)).toHaveAttribute("aria-expanded", "false");
});

test("no celular a configuração também abre embaixo da linha e cabe na largura", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // Com 30 chaves (um server.properties de verdade tem mais), a configuração fica mais alta que a tela.
  await abrirComMuitas(
    page,
    Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`chave-${i + 1}`, `${i}`])),
  );
  await naBeiraDeBaixo(page, 20);
  await ver(page, 20).click();
  await tituloAVista(page, 20);
  expect(await linhaDeCima(page, 20)).toBe("Revisão 20");
  await expect(page.getByRole("button", { name: "Voltar para esta" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("a atualização automática não puxa a página de volta para a revisão aberta", async ({ page }) => {
  await abrirComMuitas(page);
  await ver(page, 10).click();
  await expect(titulo(page, 10)).toBeInViewport();
  await page.evaluate(() => window.scrollTo(0, 0));
  // O topo da página se atualiza a cada 5 s; a página tem que ficar onde a pessoa deixou.
  const leitura = page.waitForRequest((req) => /\/api\/v1\/servers\/[^/]+$/.test(req.url()), {
    timeout: 8000,
  });
  await leitura;
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect(titulo(page, 10)).toBeAttached();
});
