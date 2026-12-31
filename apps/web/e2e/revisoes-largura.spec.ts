import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir, id } from "./servidor";

// De 761 a 819 px o menu lateral fica ao lado e a tabela de Revisões alargava a página (820 px), com
// rolagem para os lados. Agora, até 833 px, cada linha vira um bloco "rótulo: valor", como no
// celular, e autor longo quebra linha em vez de alargar a coluna.
const autorLongo = "a".repeat(60);
const linha = (page: Page, n: number) =>
  page
    .getByRole("row")
    .filter({ has: page.getByText(`Revisão ${n}`, { exact: true }) })
    .first();

for (const [w, data] of [
  [320, "flex"],
  [760, "flex"],
  [761, "flex"],
  [800, "flex"],
  [819, "flex"],
  [833, "flex"],
  [834, "table-cell"],
  [844, "table-cell"],
  [900, "table-cell"],
  [1280, "table-cell"],
] as const)
  test(`em ${w} px a página não ganha rolagem lateral, com Ver fechado e aberto`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: 800 });
    await abrir(page);
    const falso = await revisoesFalsas(page);
    for (let n = 2; n <= 12; n++)
      falso.publicarPorFora({ memoryMb: 1024 + n }, n === 12 ? autorLongo : undefined);
    await page.getByRole("link", { name: "Revisões" }).click();
    await expect(linha(page, 12)).toContainText(autorLongo);
    const largura = () => page.evaluate(() => document.documentElement.scrollWidth);
    expect(await largura()).toBe(w);
    // Abaixo de 834 px a data vira "rótulo: valor"; a partir dali, coluna da tabela.
    await expect(linha(page, 12).locator('td[data-label="Data"]')).toHaveCSS("display", data);
    // Nos blocos, o nome longo quebra, mas o rótulo "Autor" não encolhe.
    const autor = linha(page, 12).locator('td[data-label="Autor"]');
    if (data === "flex")
      expect(await autor.evaluate((td) => getComputedStyle(td, "::before").flexShrink)).toBe("0");
    for (const n of [12, 11]) {
      await linha(page, n).getByRole("button", { name: "Ver", exact: true }).click();
      await expect(page.getByRole("heading", { name: `Revisão ${n}`, exact: true })).toBeVisible();
      expect(await largura()).toBe(w);
      await expect(linha(page, n).getByRole("button", { name: "Fechar" })).toBeInViewport({ ratio: 1 });
    }
  });

// Nos blocos o cabeçalho da tabela sai da tela (fica só para leitor de tela) e cada valor mostra o
// próprio rótulo. A partir de 834 px volta o cabeçalho e os rótulos somem. Confere o texto dos rótulos,
// não só a largura: sem ele, Data, Autor e O que mudou ficariam sem nome nos blocos.
test("nos blocos aparecem os rótulos Data, Autor e O que mudou e em 834 px volta o cabeçalho, com Ver fechado e aberto", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await abrir(page);
  const falso = await revisoesFalsas(page);
  for (let n = 2; n <= 12; n++)
    falso.publicarPorFora({ memoryMb: 1024 + n }, n === 12 ? autorLongo : undefined);
  await page.getByRole("link", { name: "Revisões" }).click();
  await expect(linha(page, 12)).toContainText(autorLongo);
  const ler = () =>
    linha(page, 12).evaluate((tr) => {
      const thead = tr.closest("table")?.querySelector("thead");
      if (!thead) return null;
      const cabecalho = getComputedStyle(thead);
      const rotulos = Array.from(tr.querySelectorAll("[data-label]"), (td) =>
        getComputedStyle(td, "::before").content.replaceAll('"', ""),
      );
      return {
        cabecalho: cabecalho.position,
        corte: cabecalho.clipPath,
        rotulos: rotulos.join("|"),
        largura: document.documentElement.scrollWidth,
      };
    });
  for (const aberto of [false, true]) {
    if (aberto) {
      await linha(page, 12).getByRole("button", { name: "Ver", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Revisão 12", exact: true })).toBeVisible();
    }
    for (const w of [320, 390, 760, 761, 790, 800, 819, 820, 832, 833, 834, 835, 844, 900, 1024, 1280]) {
      await page.setViewportSize({ width: w, height: 800 });
      const esperado =
        w < 834
          ? { cabecalho: "absolute", corte: "inset(50%)", rotulos: "Data|Autor|O que mudou", largura: w }
          : { cabecalho: "static", corte: "none", rotulos: "none|none|none", largura: w };
      await expect.poll(ler, { message: `${w} px, Ver ${aberto ? "aberto" : "fechado"}` }).toEqual(esperado);
    }
  }
});

// Sem autor longo na lista, nada alarga a coluna Autor: na tabela, nome curto (Painel, dono, demo) tem
// de ficar numa linha, como antes desta mudança. Textos reais em "O que mudou", com uma volta de revisão.
test("na tabela, de 834 a 1100 px, nome curto de autor fica numa linha, com Ver fechado e aberto", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await abrir(page);
  const falso = await revisoesFalsas(page);
  const mudancas = [
    { memoryMb: 2048 },
    { properties: { difficulty: "hard", "max-players": "30", motd: "Vale do Cedro" } },
    { secrets: { "rcon.password": "valor-ficticio" } },
    { memoryMb: 4096, cpuPercent: 200, diskMb: 10240 },
  ];
  for (let n = 2; n <= 12; n++)
    if (n === 10) {
      // A revisão 10 é uma volta para a 3, pedida à API falsa como o painel pede.
      await page.evaluate(async (url) => {
        const previa = await (await fetch(`${url}/diff`)).json();
        const body = JSON.stringify({ ...previa, confirmDowngrade: false });
        const headers = { "content-type": "application/json" };
        await fetch(`${url}/restore`, { method: "POST", headers, body });
      }, `/api/v1/servers/${id}/revisions/3`);
    } else falso.publicarPorFora(mudancas[n % mudancas.length] ?? {}, n % 3 ? "dono" : "demo");
  await page.getByRole("link", { name: "Revisões" }).click();
  await expect(linha(page, 10)).toContainText("Voltou para a revisão 3");
  const partidos = () =>
    page.evaluate(() => ({
      largura: document.documentElement.scrollWidth,
      nomes: Array.from(document.querySelectorAll('tbody td[data-label="Autor"]'), (td) => {
        const faixa = document.createRange();
        faixa.selectNodeContents(td);
        const caixas = Array.from(faixa.getClientRects()).filter((r) => r.width > 0);
        const linhas = new Set(caixas.map((r) => Math.round(r.top)));
        return `${td.textContent}:${linhas.size}`;
      }).filter((nome) => !nome.endsWith(":1")),
    }));
  for (const aberto of [false, true]) {
    if (aberto) {
      await linha(page, 12).getByRole("button", { name: "Ver", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Revisão 12", exact: true })).toBeVisible();
    }
    for (const w of [834, 844, 880, 900, 960, 1024, 1100]) {
      await page.setViewportSize({ width: w, height: 800 });
      await expect
        .poll(partidos, { message: `${w} px, Ver ${aberto ? "aberto" : "fechado"}` })
        .toEqual({ largura: w, nomes: [] });
    }
  }
});

// Nomes comuns de 7 a 10 letras também ficam numa linha na tabela, de 860 px para cima (abaixo disso a
// tabela não cabe e a coluna cede). Com e sem o nome de 60 letras, que quebra sem alargar a página.
for (const longo of [false, true])
  test(`na tabela, de 860 a 1280 px, nome de 7 a 10 letras fica numa linha${longo ? ", com autor longo" : ""}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await abrir(page);
    const falso = await revisoesFalsas(page);
    const nomes = [
      "rodrigo",
      "fernanda",
      "guilherme",
      "moderadora",
      "marina",
      "jp",
      "dono",
      "demo",
      "rodrigo",
    ];
    if (longo) nomes.push(autorLongo, "fernanda");
    else nomes.push("moderadora", "guilherme");
    const mudancas = [
      { properties: { difficulty: "hard", "max-players": "30", motd: "Vale do Cedro" } },
      { memoryMb: 4096, cpuPercent: 200, diskMb: 10240 },
      { secrets: { "rcon.password": "valor-ficticio" } },
    ];
    for (const [i, nome] of nomes.entries()) falso.publicarPorFora(mudancas[i % mudancas.length] ?? {}, nome);
    await page.getByRole("link", { name: "Revisões" }).click();
    await expect(linha(page, 12)).toContainText(nomes[10] ?? "");
    const medir = () =>
      page.evaluate(() => ({
        largura: document.documentElement.scrollWidth,
        partidos: Array.from(document.querySelectorAll('tbody td[data-label="Autor"]'), (td) => {
          const faixa = document.createRange();
          faixa.selectNodeContents(td);
          const caixas = Array.from(faixa.getClientRects()).filter((r) => r.width > 0);
          return { nome: td.textContent ?? "", linhas: new Set(caixas.map((r) => Math.round(r.top))).size };
        })
          .filter((x) => x.nome.length <= 10 && x.linhas !== 1)
          .map((x) => x.nome),
      }));
    for (const aberto of [false, true]) {
      if (aberto) {
        await linha(page, 12).getByRole("button", { name: "Ver", exact: true }).click();
        await expect(page.getByRole("heading", { name: "Revisão 12", exact: true })).toBeVisible();
      }
      for (const w of [860, 870, 880, 900, 960, 1024, 1100, 1180, 1280]) {
        await page.setViewportSize({ width: w, height: 800 });
        await expect
          .poll(medir, { message: `${w} px, Ver ${aberto ? "aberto" : "fechado"}` })
          .toEqual({ largura: w, partidos: [] });
      }
    }
  });
