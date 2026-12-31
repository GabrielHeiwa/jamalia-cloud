import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir, fotos } from "./servidor";

// Rodadas 4 e 5: o que o Revisor bloqueou (MiB exatos, Cancelar no envio, aplicar de novo) e o 409 com a prévia nova.
const botao = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const linha = (page: Page, n: number) =>
  page.getByRole("row").filter({ has: page.getByText(`Revisão ${n}`, { exact: true }) });
const REINICIA = "Se o servidor estiver ligado, ele reinicia. Quem estiver jogando sai por alguns segundos.";
const DISCO =
  "O server.properties da máquina está diferente da revisão: o painel reescreve e o servidor reinicia.";

/** 409 `previa_desatualizada` como no #50: a prévia de agora vem no corpo, lida do disco da máquina. */
const previaDoDisco = (baseRevision: number, changes: object[]) => ({
  status: 409,
  json: {
    error: "previa_desatualizada",
    message: "O efeito mudou desde a prévia. Veja de novo.",
    preview: {
      changes,
      needs: "restart",
      reasons: [DISCO],
      downgrade: false,
      baseRevision,
      version: "disco-1",
    },
  },
});
const publicada = (number: number, extra: object = {}) => ({
  status: 201,
  json: {
    revision: {
      number,
      createdAt: new Date().toISOString(),
      author: "dono",
      note: null,
      commit: "c",
      ...extra,
    },
    applied: "restarted",
  },
});

async function abrirConfiguracoes(page: Page, opcoes: Parameters<typeof revisoesFalsas>[1] = {}) {
  await abrir(page);
  await revisoesFalsas(page, opcoes);
  await page.getByRole("link", { name: "Configurações" }).click();
  await expect(page.getByText("Estes são os valores da revisão 1")).toBeVisible();
}

test("1.024 e 1.025 MiB não aparecem iguais no formulário, na prévia e no histórico", async ({ page }) => {
  await abrirConfiguracoes(page, { config: { memoryMb: 1025 } });
  const opcoes = page.locator("#memoria option");
  await expect(opcoes.nth(0)).toHaveText("1.025 MiB");
  // Sempre MiB primeiro; o GB vem entre parênteses só quando é inteiro.
  await expect(opcoes.nth(1)).toHaveText("1.024 MiB (1 GB)");
  await expect(page.getByLabel("Memória")).toHaveValue("1025");
  await page.getByLabel("Memória").selectOption("1024");
  await botao(page, "Salvar rascunho").click();
  await botao(page, "Publicar").click();
  const dialogo = page.getByRole("dialog");
  await expect(
    dialogo.getByRole("row", { name: /Memória\s*1\.025 MiB\s*1\.024 MiB \(1 GB\)/ }),
  ).toBeVisible();
  await fotos(page, "41-mib-exato-previa");
  await dialogo.getByRole("button", { name: "Publicar" }).click();
  await expect(page.getByText("Publicado como revisão 2.")).toBeVisible();

  await page.getByRole("link", { name: "Revisões" }).click();
  await linha(page, 1).getByRole("button", { name: "Ver" }).click();
  await expect(page.locator("dd").filter({ hasText: /^1\.025 MiB$/ })).toBeVisible();
  await linha(page, 2).getByRole("button", { name: "Ver" }).click();
  await expect(page.locator("dd").filter({ hasText: /^1\.024 MiB \(1 GB\)$/ })).toBeVisible();
  await fotos(page, "42-mib-exato-historico");
});

test("limite de disco múltiplo de 1.024 aparece em MiB na prévia e no histórico", async ({ page }) => {
  await abrirConfiguracoes(page);
  await page.getByLabel(/Limite de disco/).fill("2048");
  await botao(page, "Salvar rascunho").click();
  await botao(page, "Publicar").click();
  const dialogo = page.getByRole("dialog");
  await expect(
    dialogo.getByRole("row", { name: /Limite de disco\s*Padrão\s*2\.048 MiB \(2 GB\)/ }),
  ).toBeVisible();
  await dialogo.getByRole("button", { name: "Publicar" }).click();
  await expect(page.getByText("Publicado como revisão 2.")).toBeVisible();
  await page.getByRole("link", { name: "Revisões" }).click();
  await linha(page, 2).getByRole("button", { name: "Ver" }).click();
  await expect(page.locator("dd").filter({ hasText: /^2\.048 MiB \(2 GB\)$/ })).toBeVisible();
});

test("durante o envio, Cancelar e Esc não fecham, e o resultado aparece no fim", async ({ page }) => {
  await abrirConfiguracoes(page);
  let soltar = () => {};
  const espera = new Promise<void>((resolve) => {
    soltar = resolve;
  });
  await page.route("**/draft/publish", async (route) => {
    await espera;
    return route.fallback();
  });
  await page.getByLabel("Memória").selectOption({ label: "6.144 MiB (6 GB)" });
  await botao(page, "Salvar rascunho").click();
  await botao(page, "Publicar").click();
  const dialogo = page.getByRole("dialog");
  await dialogo.getByRole("button", { name: "Publicar" }).click();
  await expect(dialogo.getByRole("button", { name: "Cancelar" })).toBeDisabled();
  await expect(dialogo.getByRole("status")).toContainText("Não dá para cancelar no meio");
  await page.keyboard.press("Escape");
  await expect(dialogo).toBeVisible();
  await fotos(page, "43-enviando");
  soltar();
  await expect(
    page.getByText("Publicado como revisão 2. O servidor reiniciou com as mudanças."),
  ).toBeVisible();
  await expect(dialogo).toBeHidden();
});

test("publicar: se o efeito mudou no disco, mostra a prévia nova e pede de novo", async ({ page }) => {
  await abrirConfiguracoes(page);
  const enviados: { version?: string; baseRevision?: number }[] = [];
  await page.route("**/draft/publish", (route) => {
    enviados.push(route.request().postDataJSON());
    const cpu = { kind: "setting", key: "cpuPercent", change: "changed", from: null, to: 150 };
    return route.fulfill(enviados.length === 1 ? previaDoDisco(1, [cpu]) : publicada(2));
  });
  await page.getByLabel(/Limite de CPU/).fill("150");
  await botao(page, "Salvar rascunho").click();
  await botao(page, "Publicar").click();
  const dialogo = page.getByRole("dialog");
  await expect(dialogo).toContainText("Os limites mudam na hora, sem desligar o servidor.");
  await dialogo.getByRole("button", { name: "Publicar" }).click();
  await expect(dialogo.getByRole("alert")).toContainText(`O efeito agora é outro: ${REINICIA}`);
  await expect(dialogo).toContainText(DISCO);
  await expect(dialogo).not.toContainText("Os limites mudam na hora");
  await fotos(page, "44-publicar-efeito-mudou");
  await dialogo.getByRole("button", { name: "Publicar" }).click();
  await expect(page.getByText("Publicado como revisão 2. O servidor reiniciou")).toBeVisible();
  expect(enviados[1]).toMatchObject({ version: "disco-1", baseRevision: 1 });
});

test("voltar: se o efeito mudou no disco, mostra a prévia nova e pede de novo", async ({ page }) => {
  await abrirConfiguracoes(page);
  await page.getByLabel(/Limite de CPU/).fill("150");
  await botao(page, "Salvar rascunho").click();
  await botao(page, "Publicar").click();
  await page.getByRole("dialog").getByRole("button", { name: "Publicar" }).click();
  await expect(page.getByText("Publicado como revisão 2.")).toBeVisible();

  const enviados: { version?: string; baseRevision?: number }[] = [];
  await page.route("**/revisions/1/restore", (route) => {
    enviados.push(route.request().postDataJSON());
    const cpu = { kind: "setting", key: "cpuPercent", change: "changed", from: 150, to: null };
    return route.fulfill(enviados.length === 1 ? previaDoDisco(2, [cpu]) : publicada(3, { restoredFrom: 1 }));
  });
  await page.getByRole("link", { name: "Revisões" }).click();
  await linha(page, 1).getByRole("button", { name: "Ver" }).click();
  await botao(page, "Voltar para esta").click();
  const dialogo = page.getByRole("dialog");
  await expect(dialogo).toContainText("Os limites mudam na hora, sem desligar o servidor.");
  await dialogo.getByRole("button", { name: "Voltar para a revisão 1" }).click();
  await expect(dialogo.getByRole("alert")).toContainText("Algo mudou depois que você abriu esta janela.");
  await expect(dialogo.getByRole("alert")).toContainText(`O efeito agora é outro: ${REINICIA}`);
  await expect(dialogo).toContainText(DISCO);
  await fotos(page, "45-voltar-efeito-mudou");
  await dialogo.getByRole("button", { name: "Voltar para a revisão 1" }).click();
  await expect(page.getByText("Pronto: a revisão 3 usa as configurações da revisão 1.")).toBeVisible();
  expect(enviados[1]).toMatchObject({ version: "disco-1", baseRevision: 2 });
});

test("aplicar de novo sem memória livre diz que a revisão continua pendente", async ({ page }) => {
  await abrirConfiguracoes(page, { maquinaFora: true });
  await page.route("**/revisions/apply", (route) =>
    route.fulfill({
      status: 409,
      json: { error: "memoria_insuficiente", message: "A máquina não tem memória livre para este servidor." },
    }),
  );
  await page.getByLabel("Memória").selectOption({ label: "6.144 MiB (6 GB)" });
  await botao(page, "Salvar rascunho").click();
  await botao(page, "Publicar").click();
  await page.getByRole("dialog").getByRole("button", { name: "Publicar" }).click();
  await page.getByRole("link", { name: "Abrir Revisões para aplicar de novo" }).click();
  await botao(page, "Aplicar de novo").click();
  await expect(page.getByText("A máquina não tem memória livre para este servidor.")).toBeVisible();
  await expect(page.getByText("A revisão 2 continua pendente: diminua a memória")).toBeVisible();
  await fotos(page, "46-sem-memoria");
});
