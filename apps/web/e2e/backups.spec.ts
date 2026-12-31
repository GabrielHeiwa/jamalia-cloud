import { expect, type Page, test } from "@playwright/test";
import { backup, backupsFalsos } from "./backups";
import { abrir, fotos } from "./servidor";

// E2-06 a E2-08: a aba Backups lista os backups do mundo com a revisão, o tipo e o tamanho, e o dono faz
// um backup manual na hora.
const linhas = (page: Page) => page.getByTestId("backup");
const fazer = (page: Page) => page.getByRole("button", { name: /Fazer backup agora|Fazendo backup/ });

async function aba(page: Page) {
  await page.getByRole("link", { name: "Backups", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Backups", exact: true })).toBeVisible();
}

test("lista do mais novo para o mais antigo, com revisão, tipo, tamanho e estado", async ({ page }) => {
  await abrir(page);
  await backupsFalsos(page, {
    lista: [
      backup({ weekly: true, revision: 1, sizeBytes: 1023 }),
      backup({ revision: 1, sizeBytes: 1536 }),
      backup({ kind: "publish", revision: 2, sizeBytes: 52_428_800 }),
      backup({ kind: "before_revert", revision: 3, sizeBytes: 1_288_490_189, minecraftVersion: "1.21.1" }),
      backup({
        kind: "manual",
        revision: null,
        note: "antes do plugin novo",
        createdAt: "2026-12-20T04:05:00Z",
      }),
      backup({ status: "failed", failure: "gravacao_nao_pausada", sizeBytes: null, revision: 4 }),
    ],
  });
  await aba(page);
  await expect(page.getByText("/srv/jamalia-backups", { exact: true })).toBeVisible();
  await expect(page.getByText(/um por dia às 4h/)).toBeVisible();
  await expect(page.getByText(/Ficam os 7 diários, os 4 semanais, os 10 de antes de publicar/)).toBeVisible();
  // Só as 5 colunas de dados (Feito em até Estado), para a conferência não depender de botões na linha.
  const textos: string[] = [];
  for (const linha of await linhas(page).all()) {
    const celulas = await linha.locator("td:nth-child(-n+5)").allInnerTexts();
    textos.push(celulas.join(" ").replace(/\s+/g, " ").trim());
  }
  expect(textos).toEqual([
    expect.stringMatching(/Revisão 4 .*Diário — Falhou O jogo não pausou a gravação do mundo a tempo\.$/),
    expect.stringMatching(/antes do plugin novo Sem revisão Minecraft 1\.21\.4 Manual 50 MB Pronto$/),
    expect.stringMatching(/Revisão 3 Minecraft 1\.21\.1 Antes de voltar 1,2 GB Pronto$/),
    expect.stringMatching(/Revisão 2 Minecraft 1\.21\.4 Antes de publicar 50 MB Pronto$/),
    expect.stringMatching(/Revisão 1 Minecraft 1\.21\.4 Diário 1,5 KB Pronto$/),
    expect.stringMatching(/Revisão 1 Minecraft 1\.21\.4 Diário e semanal 1\.023 B Pronto$/),
  ]);
  // A data vem no fuso de quem olha: 04:05 UTC é 01:05 em São Paulo.
  await expect(linhas(page).nth(1)).toContainText("20/12/2026, 01:05");
  await fotos(page, "backups-lista");
});

test("backup manual: começa como Copiando e vira Pronto com o tamanho, sem recarregar", async ({ page }) => {
  await abrir(page);
  const falso = await backupsFalsos(page, { lista: [backup()] });
  await aba(page);
  await page.getByLabel("Nota (opcional)").fill("antes da\nfesta");
  await expect(page.getByLabel("Nota (opcional)")).toHaveValue("antes da festa");
  await fazer(page).click();
  await expect(page.getByRole("status").filter({ hasText: "O backup começou" })).toBeVisible();
  await expect(linhas(page)).toHaveCount(2);
  await expect(linhas(page).first()).toContainText("Copiando");
  await expect(linhas(page).first()).toContainText("—");
  // Um backup por vez: enquanto copia, o botão fica travado.
  await expect(fazer(page)).toBeDisabled();
  await expect(fazer(page)).toHaveText("Fazendo backup…");
  await expect(linhas(page).first()).toContainText("Pronto", { timeout: 10_000 });
  await expect(linhas(page).first()).toContainText("1,2 GB");
  await expect(linhas(page).first()).toContainText("antes da festa");
  await expect(linhas(page).first()).toContainText("Manual");
  await expect(fazer(page)).toBeEnabled();
  await expect(page.getByLabel("Nota (opcional)")).toHaveValue("");
  expect(falso.pedidos).toEqual([{ note: "antes da festa" }]);
});

test("sem nota, o pedido vai vazio; recusa da API aparece e o botão volta", async ({ page }) => {
  await abrir(page);
  const falso = await backupsFalsos(page, {
    recusar: {
      status: 409,
      error: "restauracao_em_andamento",
      message: "Este servidor está sendo restaurado. Espere terminar.",
    },
  });
  await aba(page);
  await expect(
    page.getByText("Ainda não há backups. O primeiro diário sai às 4h, ou faça um agora."),
  ).toBeVisible();
  await page.getByLabel("Nota (opcional)").fill("   ");
  await fazer(page).click();
  await expect(page.locator(".notice-error")).toHaveText(
    "Este servidor está sendo restaurado. Espere terminar.",
  );
  await expect(fazer(page)).toBeEnabled();
  expect(falso.pedidos).toEqual([{}]);
});

test("nota longa e nada de rolagem lateral no celular", async ({ page }) => {
  await abrir(page);
  await backupsFalsos(page, { lista: [backup({ kind: "manual", note: "x".repeat(200) })] });
  await aba(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await fotos(page, "backups-nota-longa");
});
