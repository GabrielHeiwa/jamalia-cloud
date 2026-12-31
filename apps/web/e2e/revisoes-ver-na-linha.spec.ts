import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir, fotos } from "./servidor";

// Com muitas revisões, Ver abria a configuração embaixo da tabela inteira, fora da tela, e parecia que
// o botão não fazia nada. Agora ela abre logo abaixo da linha clicada.
const linha = (page: Page, n: number) =>
  page.getByRole("row").filter({ has: page.getByText(`Revisão ${n}`, { exact: true }) });
const titulo = (page: Page, n: number) => page.getByRole("heading", { name: `Revisão ${n}`, exact: true });
const ver = (page: Page, n: number) => linha(page, n).getByRole("button", { name: "Ver", exact: true });

/** Revisões 1 a 40: a 40 fica no topo da lista e a 1 no fim. Com `soNa`, só essa revisão leva as chaves. */
async function abrirComMuitas(page: Page, properties?: Record<string, string>, soNa?: number) {
  await abrir(page);
  const falso = await revisoesFalsas(page);
  for (let n = 2; n <= 40; n++)
    falso.publicarPorFora({
      memoryMb: 1024 + n,
      ...(properties && (soNa ?? n) === n && { properties }),
    });
  await page.getByRole("link", { name: "Revisões" }).click();
  await expect(linha(page, 1)).toContainText("Estado do servidor ao ativar as revisões");
}

/** `quantas` chaves de server.properties com nomes como opcao-servidor-1. */
const chaves = (quantas: number) =>
  Object.fromEntries(Array.from({ length: quantas }, (_, i) => [`opcao-servidor-${i + 1}`, `${i}`]));

/** Número da revisão da linha logo acima da configuração aberta. */
const linhaDeCima = (page: Page, n: number) =>
  titulo(page, n).evaluate(
    (el) => el.closest("tr")?.previousElementSibling?.querySelector("strong")?.textContent ?? "",
  );

// Deixa a linha encostada no fim da tela (sem rolar, a configuração abriria inteira abaixo dela) ou,
// com `alvo` = Ver, o Ver encostado no fim, mesmo quando a linha dele é mais alta que a tela.
async function naBeiraDeBaixo(page: Page, n: number, alvo = linha(page, n)) {
  await alvo.evaluate((el) =>
    window.scrollBy({ top: el.getBoundingClientRect().bottom - window.innerHeight + 2, behavior: "instant" }),
  );
  await expect(ver(page, n)).toBeInViewport({ ratio: 1 });
}

// A linha clicada (com o Fechar) e o título da configuração inteiros na tela e abaixo da barra do topo.
// Linha e título não cabem juntos: `so` = "fechar", Fechar logo abaixo da barra e o título; "titulo", só ele.
async function tituloAVista(page: Page, n: number, so?: "fechar" | "titulo") {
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
  const fechar = daRevisao.getByRole("button", { name: "Fechar", exact: true });
  const cabeca = page.locator(`#revisao-${n} > :first-child`); // o título com Voltar para esta
  const alvos = [...(so === "titulo" ? [] : [so ? fechar : daRevisao, fechar]), cabeca];
  for (const alvo of alvos) {
    await expect(alvo).toBeInViewport({ ratio: 1 });
    const y = (await alvo.boundingBox())?.y ?? 0;
    expect(y).toBeGreaterThanOrEqual(fimDaBarra);
    if (so && alvo === alvos[0]) expect(y, "logo abaixo da barra").toBeLessThan(fimDaBarra + 16);
  }
}

test("Ver abre a configuração logo abaixo da linha, sem sair da tela, e Fechar esconde", async ({ page }) => {
  await abrirComMuitas(page);
  await naBeiraDeBaixo(page, 30);
  await ver(page, 30).click();
  await tituloAVista(page, 30);
  await expect(page.getByRole("button", { name: "Voltar para esta" })).toBeInViewport({ ratio: 1 });
  // A configuração para antes do fim da janela, com 16 px de respiro.
  const c = await page.locator("#revisao-30").boundingBox();
  expect((page.viewportSize()?.height ?? 0) - (c?.y ?? 0) - (c?.height ?? 0)).toBeCloseTo(16, 0);
  expect(await linhaDeCima(page, 30)).toBe("Revisão 30");
  const memoria = page.locator("dt", { hasText: /^Memória$/ }).locator("xpath=following-sibling::dd[1]");
  await expect(memoria).toHaveText("1.054 MiB");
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
  await page.waitForRequest((req) => /\/api\/v1\/servers\/[^/]+$/.test(req.url()), { timeout: 8000 });
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect(titulo(page, 10)).toBeAttached();
});

// A API aceita até 200 chaves, nomes de 100 letras e valores de 1000: linha e título não cabem juntos.
const longa = { [`a${"b".repeat(99)}`]: "V".repeat(1000) };
for (const [w, h, chave, so, foto, nome] of [
  [390, 844, chaves(80), "fechar", "65-linha-mais-alta-que-a-tela", "Fechar e o título ficam à vista"],
  [844, 390, longa, "fechar", "65-nome-longo-deitado", "idem, com nome de 100 letras e valor de 1000"],
  [844, 390, chaves(35), "titulo", "65-so-o-titulo", "Fechar longe do título: só o título vai para cima"],
] as const)
  test(`linha e título não cabem juntos em ${w} × ${h}: ${nome}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await abrirComMuitas(page, chave, 20);
    await naBeiraDeBaixo(page, 20, ver(page, 20));
    await ver(page, 20).click();
    await tituloAVista(page, 20, so);
    await fotos(page, foto);
  });

test("em 761 px o botão da linha cabe inteiro na janela, fechado e aberto", async ({ page }) => {
  await page.setViewportSize({ width: 761, height: 800 });
  await abrirComMuitas(page);
  for (const nome of ["Ver", "Fechar"]) {
    if (nome === "Fechar") await ver(page, 40).click();
    await page.evaluate(() => window.scrollTo({ left: 0, behavior: "instant" }));
    await expect(linha(page, 40).first().getByRole("button", { name: nome })).toBeInViewport({ ratio: 1 });
  }
});

test("trocar da revisão grande para outra mais abaixo deixa Fechar e título à vista", async ({ page }) => {
  await abrirComMuitas(page, chaves(35), 30);
  await naBeiraDeBaixo(page, 30, ver(page, 30));
  await ver(page, 30).click();
  await tituloAVista(page, 30);
  // A configuração grande fecha e a página encolhe acima da linha nova: ela não pode ir para trás da barra.
  await ver(page, 23).click();
  await tituloAVista(page, 23);
  await expect(titulo(page, 30)).toHaveCount(0);
});

test("janela 20 px mais alta que linha e configuração: a área útil desconta a barra", async ({ page }) => {
  await abrirComMuitas(page);
  await ver(page, 30).click();
  // Linha mais configuração, medidas juntas (a rolagem suave pode estar andando).
  const bloco = await page.locator("#revisao-30").evaluate((c) => {
    const l = c.closest("tr")?.previousElementSibling?.getBoundingClientRect().top ?? 0;
    return c.getBoundingClientRect().bottom - l;
  });
  await linha(page, 30).first().getByRole("button", { name: "Fechar", exact: true }).click();
  await page.setViewportSize({ width: 1280, height: Math.round(bloco) + 20 });
  await naBeiraDeBaixo(page, 30);
  await ver(page, 30).click();
  await tituloAVista(page, 30);
});

for (const [w, h, chave] of [
  [390, 844, "a".repeat(60)],
  [320, 640, "motd"],
  [844, 390, "motd"],
] as const)
  test(`abrir não alarga a página em ${w} × ${h} (chave de ${chave.length} letras)`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await abrirComMuitas(page, { [chave]: "x" }, 20);
    const largura = () => page.evaluate(() => document.documentElement.scrollWidth);
    expect(await largura()).toBe(w);
    // Ver e Fechar têm a mesma largura: abrir não empurra as outras colunas.
    const botao = linha(page, 20)
      .first()
      .getByRole("button", { name: /^(Ver|Fechar)$/ });
    const antes = (await botao.boundingBox())?.width;
    await ver(page, 20).click();
    await expect(titulo(page, 20)).toBeVisible();
    await expect(page.locator("dt").filter({ hasText: chave })).toBeVisible();
    expect(await largura()).toBe(w);
    expect((await botao.boundingBox())?.width).toBe(antes);
  });

test("com movimento reduzido a página pula sem animação; sem ele, rola suave", async ({ page }) => {
  // Anota o jeito de cada rolagem que a página pede.
  await page.addInitScript(() => {
    const w = window as unknown as { rolagens: string[] };
    w.rolagens = [];
    const jeito = (o: unknown) =>
      typeof o === "object" && o && "behavior" in o ? String(o.behavior) : "auto";
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, o?: boolean | ScrollIntoViewOptions) {
      w.rolagens.push(jeito(o));
      return original.call(this, o);
    };
    for (const nome of ["scrollTo", "scrollBy"] as const) {
      const antigo = window[nome].bind(window) as (...a: unknown[]) => void;
      window[nome] = ((...a: unknown[]) => {
        w.rolagens.push(jeito(a[0]));
        antigo(...a);
      }) as typeof window.scrollTo;
    }
  });
  const rolagens = () =>
    page.evaluate(() => (window as unknown as { rolagens: string[] }).rolagens.splice(0));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await abrirComMuitas(page);
  await naBeiraDeBaixo(page, 30);
  await rolagens();
  await ver(page, 30).click();
  await tituloAVista(page, 30);
  const reduzido = await rolagens();
  expect(reduzido.length).toBeGreaterThan(0);
  expect(reduzido).not.toContain("smooth");
  const css = await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior);
  expect(css).not.toBe("smooth");

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await linha(page, 30).first().getByRole("button", { name: "Fechar", exact: true }).click();
  await naBeiraDeBaixo(page, 25);
  await rolagens();
  await ver(page, 25).click();
  await tituloAVista(page, 25);
  expect(await rolagens()).toContain("smooth");
});
