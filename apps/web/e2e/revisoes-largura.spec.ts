import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir } from "./servidor";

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
