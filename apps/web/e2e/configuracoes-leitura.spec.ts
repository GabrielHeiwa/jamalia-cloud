import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir } from "./servidor";

// Configurações lê o rascunho de novo depois de Salvar ou Descartar. Enquanto essa leitura corre, a
// janela de Publicar não confirma a prévia de antes, e quando duas leituras se cruzam só a mais nova
// destrava a tela. Os pedidos ficam presos no navegador até o teste soltar cada um.

const botao = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

function porta() {
  let soltar = () => {};
  const espera = new Promise<void>((ok) => {
    soltar = ok;
  });
  return { soltar: () => soltar(), espera };
}

/** Configurações com um rascunho salvo de 125% de CPU. Conta os envios de Publicar. */
async function comRascunho(page: Page) {
  await abrir(page);
  await revisoesFalsas(page);
  await page.getByRole("link", { name: "Configurações" }).click();
  const cpu = page.getByLabel(/Limite de CPU/);
  await cpu.fill("125");
  await botao(page, "Salvar rascunho").click();
  await expect(page.getByText(/Há um rascunho salvo/)).toBeVisible();
  const envios = { n: 0 };
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/draft/publish")) envios.n++;
  });
  return { cpu, envios };
}

for (const acao of ["Salvar", "Descartar"] as const) {
  test(`configurações • ${acao} em curso com a janela de Publicar aberta: Publicar trava na leitura nova`, async ({
    page,
  }) => {
    const { cpu, envios } = await comRascunho(page);
    const [gravacao, leitura] = [porta(), porta()];
    const chegou = { gravar: false, ler: false };
    await page.route(/\/draft$/, async (route) => {
      const ler = route.request().method() === "GET";
      chegou[ler ? "ler" : "gravar"] = true;
      await (ler ? leitura : gravacao).espera;
      await route.fallback();
    });
    const janela = page.getByRole("dialog");
    try {
      if (acao === "Salvar") {
        await cpu.fill("175");
        await botao(page, "Salvar rascunho").click();
      } else {
        page.once("dialog", (d) => d.accept());
        await botao(page, "Descartar").click();
      }
      await expect.poll(() => chegou.gravar).toBe(true);
      await botao(page, "Publicar").click();
      await expect(janela).toContainText("125%");
      gravacao.soltar();
      await expect.poll(() => chegou.ler).toBe(true);
      await expect(janela).toContainText(
        "Lendo o rascunho de novo. Publicar volta quando a leitura terminar.",
      );
      await expect(janela.getByRole("button", { name: "Publicar", exact: true })).toBeDisabled();
      await janela.getByRole("button", { name: "Cancelar" }).click();
    } finally {
      gravacao.soltar();
      leitura.soltar();
    }
    await expect(cpu).toBeEnabled();
    await expect(cpu).toHaveValue(acao === "Salvar" ? "175" : "");
    expect(envios.n).toBe(0);
  });
}

test("configurações • Salvar e Descartar juntos: a leitura mais velha não destrava a tela", async ({
  page,
}) => {
  const { cpu, envios } = await comRascunho(page);
  const [put, del, velha, nova] = [porta(), porta(), porta(), porta()];
  const chegou = { put: false, del: false, leituras: 0, velha: false };
  // O que a API respondeu ao PUT, antes do descarte: é o que a leitura mais velha traz.
  let depoisDoPut = "";
  page.on("response", async (res) => {
    if (res.request().method() === "PUT" && res.url().endsWith("/draft")) depoisDoPut = await res.text();
  });
  await page.route(/\/draft$/, async (route) => {
    const metodo = route.request().method();
    if (metodo !== "GET") {
      chegou[metodo === "PUT" ? "put" : "del"] = true;
      await (metodo === "PUT" ? put : del).espera;
      return route.fallback();
    }
    if (++chegou.leituras > 1) {
      await nova.espera;
      return route.fallback();
    }
    await velha.espera;
    await route.fulfill({ contentType: "application/json", body: depoisDoPut });
    chegou.velha = true;
  });
  const salvo = page.getByText(/Há um rascunho salvo/);
  try {
    await cpu.fill("175");
    await botao(page, "Salvar rascunho").click();
    await expect.poll(() => chegou.put).toBe(true);
    page.once("dialog", (d) => d.accept());
    await botao(page, "Descartar").click();
    await expect.poll(() => chegou.del).toBe(true);
    put.soltar();
    await expect.poll(() => depoisDoPut).toContain('"saved":true');
    await expect.poll(() => chegou.leituras).toBe(1);
    del.soltar();
    await expect.poll(() => chegou.leituras).toBe(2);
    velha.soltar();
    await expect.poll(() => chegou.velha).toBe(true);
    // Tempo para a tela usar a resposta velha: com a mais nova a caminho, nada destrava.
    await page.waitForTimeout(1000);
    await expect(cpu).toBeDisabled();
    await expect(salvo).toHaveCount(0);
  } finally {
    for (const p of [put, del, velha, nova]) p.soltar();
  }
  await expect(cpu).toBeEnabled();
  await expect(cpu).toHaveValue("");
  await expect(salvo).toHaveCount(0);
  expect(envios.n).toBe(0);
});
