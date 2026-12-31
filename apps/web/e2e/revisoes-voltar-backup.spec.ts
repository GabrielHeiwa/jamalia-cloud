import { expect, type Page, test } from "@playwright/test";
import { backup, backupsFalsos } from "./backups";
import { revisoesFalsas } from "./revisoes";
import { abrir, fotos } from "./servidor";

// E2-05: voltar uma revisão muda só as configurações; se a revisão de destino tem backups prontos, a
// tela pergunta se o mundo volta também, e restaurar pede o nome do servidor (G-06).
const janela = (page: Page) => page.getByRole("dialog");
const nome = (page: Page) => janela(page).getByLabel("Para confirmar, digite Vale do Cedro");

/** Revisão 2 publicada por fora; a tela volta para a revisão 1, que tem `daRevisao1` (do mais novo). */
async function voltarParaA1(page: Page, daRevisao1: ReturnType<typeof backup>[]) {
  await abrir(page);
  const falso = await backupsFalsos(page, { lista: [...daRevisao1].reverse(), restauro: 5000 });
  const revs = await revisoesFalsas(page, { backupsDaRevisao: (n) => (n === 1 ? daRevisao1 : []) });
  revs.publicarPorFora({ memoryMb: 6144 });
  await page.getByRole("link", { name: "Revisões" }).click();
  const linha = page.getByRole("row").filter({ has: page.getByText("Revisão 1", { exact: true }) });
  await linha.getByRole("button", { name: "Ver" }).click();
  await page.getByRole("button", { name: "Voltar para esta", exact: true }).click();
  await janela(page).getByRole("button", { name: "Voltar para a revisão 1" }).click();
  await expect(page.getByText("Pronto: a revisão 3 usa as configurações da revisão 1.")).toBeVisible();
  return falso;
}

// A API manda do mais novo para o mais antigo.
const novo = () =>
  backup({
    kind: "publish",
    revision: 1,
    note: "antes da festa",
    sizeBytes: 1_288_490_189,
    createdAt: "2026-12-21T22:30:00Z",
  });
const velho = () =>
  backup({ revision: 1, weekly: true, sizeBytes: 52_428_800, createdAt: "2026-12-21T07:00:00Z" });
const horas = (h: number) => new Date(Date.UTC(2026, 11, 21, h)).toISOString();

test("a janela de voltar avisa do backup de agora", async ({ page }) => {
  await abrir(page);
  const revs = await revisoesFalsas(page);
  revs.publicarPorFora({ memoryMb: 6144 });
  await page.getByRole("link", { name: "Revisões" }).click();
  await page
    .getByRole("row")
    .filter({ has: page.getByText("Revisão 1", { exact: true }) })
    .getByRole("button", { name: "Ver" })
    .click();
  await page.getByRole("button", { name: "Voltar para esta", exact: true }).click();
  await expect(janela(page)).toContainText("Antes, o painel guarda um backup do mundo de agora.");
  await janela(page).getByRole("button", { name: "Voltar para a revisão 1" }).click();
  // Sem backup da revisão 1, nada de pergunta.
  await expect(page.getByText("Pronto: a revisão 3 usa as configurações da revisão 1.")).toBeVisible();
  await expect(janela(page)).toHaveCount(0);
});

test("com backups da revisão, pergunta; Agora não deixa o mundo como está", async ({ page }) => {
  const falso = await voltarParaA1(page, [novo(), velho()]);
  await expect(janela(page).getByRole("heading", { name: "Restaurar também um backup?" })).toBeVisible();
  await expect(janela(page)).toContainText("o mundo continua o de agora");
  const opcoes = janela(page).getByRole("radio");
  await expect(opcoes).toHaveCount(2);
  await expect(opcoes.first()).toBeChecked();
  await expect(janela(page).getByRole("group", { name: "Backups da revisão 1" })).toContainText(
    /Antes de publicar · 1,2 GB · antes da festa.*Diário e semanal · 50 MB/,
  );
  // A pergunta fica na página, logo abaixo do aviso da volta, e não trava o resto da tela.
  await expect(page.getByRole("status").filter({ hasText: "Pronto: a revisão 3" })).toBeInViewport();
  await expect(janela(page)).toBeInViewport();
  await page.getByRole("link", { name: "Resumo" }).click({ trial: true });
  await fotos(page, "revisoes-voltar-backup");
  await janela(page).getByRole("button", { name: "Agora não" }).click();
  await expect(janela(page)).toHaveCount(0);
  await expect(page.getByText("Pronto: a revisão 3 usa as configurações da revisão 1.")).toBeVisible();
  expect(falso.mudancas).toEqual([]);
});

test("escolher um backup e digitar o nome restaura e leva para Backups", async ({ page }) => {
  const b = velho();
  const falso = await voltarParaA1(page, [novo(), b]);
  await janela(page)
    .getByRole("radio", { name: /Diário e semanal/ })
    .check();
  const restaurar = janela(page).getByRole("button", { name: "Restaurar o backup" });
  await expect(restaurar).toBeDisabled();
  await nome(page).fill("Vale do Cedro");
  await expect(restaurar).toHaveClass(/btn-primary/);
  await restaurar.click();
  await expect(janela(page)).toHaveCount(0);
  const aviso = page.getByRole("status").filter({ hasText: /^Restaurando o backup de .* \(revisão 1\)\./ });
  await expect(aviso).toContainText("O servidor desliga antes e fica desligado no fim");
  expect(falso.mudancas).toEqual([{ metodo: "restore", backup: b.id, confirm: "Vale do Cedro" }]);
  await aviso.getByRole("link", { name: "Abrir Backups" }).click();
  await expect(page.getByRole("heading", { name: "Backups", exact: true })).toBeVisible();
  await expect(page.getByTestId("backup").filter({ hasText: "Diário e semanal" })).toContainText(
    "Restaurando",
  );
});

test("erro ao restaurar fica na janela; a volta da revisão continua feita", async ({ page }) => {
  await voltarParaA1(page, [novo()]);
  await page.route(/\/backups\/[0-9a-f-]+\/restore$/, (route) =>
    route.fulfill({
      status: 409,
      json: { error: "backup_em_andamento", message: "Espere o backup em andamento terminar." },
    }),
  );
  await nome(page).fill("Vale do Cedro");
  await janela(page).getByRole("button", { name: "Restaurar o backup" }).click();
  await expect(janela(page).getByRole("alert")).toHaveText("Espere o backup em andamento terminar.");
  await expect(janela(page).getByRole("button", { name: "Restaurar o backup" })).toBeEnabled();
  await janela(page).getByRole("button", { name: "Agora não" }).click();
  await expect(page.getByText("Pronto: a revisão 3 usa as configurações da revisão 1.")).toBeVisible();
});

test("muitos backups: a lista rola dentro da caixa, sem rolagem lateral no celular", async ({ page }) => {
  const nota = "antes de trocar o mapa do evento de fim de ano com a turma toda ".repeat(3).trim();
  await voltarParaA1(page, [
    backup({ kind: "manual", revision: 1, note: nota, createdAt: horas(20) }),
    ...Array.from({ length: 7 }, (_, i) => backup({ revision: 1, createdAt: horas(10 - i) })),
  ]);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(janela(page).getByRole("radio")).toHaveCount(8);
  // Os 8 rolam dentro da lista: a caixa não cresce com eles e o nome fica logo abaixo.
  const lista = janela(page).getByRole("group", { name: "Backups da revisão 1" }).locator("div").first();
  expect(await lista.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await nome(page).scrollIntoViewIfNeeded();
  await expect(nome(page)).toBeInViewport();
  const largura = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(largura).toBeLessThanOrEqual(390);
  await fotos(page, "revisoes-voltar-muitos-backups");
});
