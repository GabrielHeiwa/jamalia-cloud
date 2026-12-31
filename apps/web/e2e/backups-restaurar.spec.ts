import { expect, type Page, test } from "@playwright/test";
import { backup, backupsFalsos } from "./backups";
import { abrir, fotos, id } from "./servidor";

// E2-05, E2-08 e G-06: restaurar e apagar um backup só depois de o dono digitar o nome do servidor.
const linha = (page: Page, texto: string) => page.getByTestId("backup").filter({ hasText: texto });
const janela = (page: Page) => page.getByRole("dialog");

async function aba(page: Page) {
  await page.getByRole("link", { name: "Backups", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Backups", exact: true })).toBeVisible();
}

test("apagar pede o nome do servidor; Cancelar não manda nada", async ({ page }) => {
  await abrir(page);
  const falso = await backupsFalsos(page, {
    lista: [
      backup({ kind: "manual", note: "fica", revision: 2 }),
      backup({ kind: "manual", note: "sai", revision: 3 }),
    ],
  });
  await aba(page);
  await linha(page, "sai").getByRole("button", { name: "Apagar" }).click();
  await expect(janela(page).getByRole("heading", { name: "Apagar este backup?" })).toBeVisible();
  await expect(janela(page)).toContainText("O arquivo do backup de");
  await expect(janela(page)).toContainText("(revisão 3) sai da máquina e da lista. Não dá para desfazer.");
  await janela(page).getByRole("button", { name: "Cancelar" }).click();
  await expect(janela(page)).toHaveCount(0);
  expect(falso.mudancas).toEqual([]);

  await linha(page, "sai").getByRole("button", { name: "Apagar" }).click();
  const apagar = janela(page).getByRole("button", { name: "Apagar o backup" });
  await expect(apagar).toBeDisabled();
  await janela(page).getByLabel("Para confirmar, digite Vale do Cedro").fill("vale do cedro");
  await expect(apagar).toBeDisabled();
  await janela(page).getByLabel("Para confirmar, digite Vale do Cedro").fill("Vale do Cedro");
  await expect(apagar).toHaveClass(/btn-danger/);
  await apagar.click();
  await expect(janela(page)).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: /^Pronto: o backup de .* \(revisão 3\) foi apagado\.$/ }),
  ).toBeVisible();
  await expect(page.getByTestId("backup")).toHaveCount(1);
  await expect(linha(page, "fica")).toBeVisible();
  expect(falso.mudancas).toEqual([
    { metodo: "DELETE", backup: expect.any(String), confirm: "Vale do Cedro" },
  ]);
});

test("restaurar: confirma com o nome, mostra Restaurando e no fim oferece ligar", async ({ page }) => {
  await abrir(page);
  const falso = await backupsFalsos(page, {
    lista: [backup({ revision: 1 }), backup({ kind: "publish", revision: 2, note: "este" })],
  });
  await aba(page);
  await linha(page, "este").getByRole("button", { name: "Restaurar" }).click();
  await expect(janela(page).getByRole("heading", { name: "Restaurar este backup?" })).toBeVisible();
  await expect(janela(page)).toContainText("o que foi criado depois some");
  await expect(janela(page)).toContainText(
    "Se o servidor estiver ligado, ele desliga antes e fica desligado no fim.",
  );
  await janela(page).getByLabel("Para confirmar, digite Vale do Cedro").fill("Vale do Cedro");
  // Restaurar não é apagar: botão principal, não vermelho (The Perigo Rule).
  await expect(janela(page).getByRole("button", { name: "Restaurar o backup" })).toHaveClass(/btn-primary/);
  await fotos(page, "backups-restaurar-janela");
  await janela(page).getByRole("button", { name: "Restaurar o backup" }).click();
  await expect(janela(page)).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: /^Restaurando o backup de .* \(revisão 2\)\./ }),
  ).toBeVisible();
  await expect(linha(page, "este")).toContainText("Restaurando");
  // Enquanto restaura, nada de outra restauração nem de apagar este backup.
  for (const botao of await page.getByRole("button", { name: "Restaurar" }).all())
    await expect(botao).toBeDisabled();
  await expect(linha(page, "este").getByRole("button", { name: "Apagar" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Fazer backup agora" })).toBeDisabled();

  const fim = page.getByRole("status").filter({
    hasText: /^Pronto: o mundo voltou a ser o do backup de .* \(revisão 2\)\. O servidor ficou desligado\./,
  });
  await expect(fim).toBeVisible({ timeout: 10_000 });
  await expect(linha(page, "este")).toContainText("Pronto");
  await expect(page.locator("[data-state]").first()).toHaveText("Desligado");
  await fotos(page, "backups-restaurado");
  await fim.getByRole("button", { name: "Ligar o servidor" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Ligando o servidor." })).toBeVisible();
  await expect(page.locator("[data-state]").first()).toHaveText("Ligando");
  expect(falso.mudancas).toEqual([
    { metodo: "restore", backup: expect.any(String), confirm: "Vale do Cedro" },
  ]);
});

test("restauração pedida em outra tela: a aba Backups também avisa o fim e oferece ligar", async ({
  page,
}) => {
  await abrir(page);
  const b = backup({ revision: 2, note: "de fora" });
  await backupsFalsos(page, { lista: [backup({ revision: 1 }), b], restauro: 2500 });
  // Como a pergunta da volta de revisão faz: o pedido sai antes de a aba Backups abrir.
  await page.evaluate(
    (url) =>
      fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: "Vale do Cedro" }),
      }),
    `/api/v1/servers/${id}/backups/${b.id}/restore`,
  );
  await aba(page);
  await expect(linha(page, "de fora")).toContainText("Restaurando");
  const fim = page.getByRole("status").filter({
    hasText: /^Pronto: o mundo voltou a ser o do backup de .* \(revisão 2\)\. O servidor ficou desligado\./,
  });
  await expect(fim).toBeVisible({ timeout: 10_000 });
  await expect(fim.getByRole("button", { name: "Ligar o servidor" })).toBeVisible();
  await expect(linha(page, "de fora")).toContainText("Pronto");
});

test("backup de outra versão do jogo: a tela sugere voltar para a revisão dele", async ({ page }) => {
  await abrir(page);
  await backupsFalsos(page, { lista: [backup({ revision: 2, minecraftVersion: "1.21.1", note: "antigo" })] });
  await aba(page);
  await linha(page, "antigo").getByRole("button", { name: "Restaurar" }).click();
  await janela(page).getByLabel("Para confirmar, digite Vale do Cedro").fill("Vale do Cedro");
  await janela(page).getByRole("button", { name: "Restaurar o backup" }).click();
  await expect(janela(page)).toHaveCount(0);
  const aviso = page.locator(".notice-error");
  await expect(aviso).toContainText(
    "Este backup é de outra versão do servidor. Volte para a revisão 2 antes.",
  );
  await expect(aviso.getByRole("link", { name: "Abrir Revisões" })).toHaveAttribute(
    "href",
    /\/servidores\/[0-9a-f-]+\/revisoes$/,
  );
  await expect(linha(page, "antigo")).toContainText("Pronto");
});

test("erro da API fica na janela, com o nome digitado, para tentar de novo", async ({ page }) => {
  await abrir(page);
  const falso = await backupsFalsos(page, { lista: [backup({ revision: 4, note: "sumiu" })] });
  let vezes = 0;
  await page.route(/\/backups\/[0-9a-f-]+\/restore$/, (route) => {
    vezes++;
    return route.fulfill({
      status: 409,
      json: { error: "backup_sumiu", message: "O arquivo deste backup não está mais na pasta da máquina." },
    });
  });
  await aba(page);
  await linha(page, "sumiu").getByRole("button", { name: "Restaurar" }).click();
  await janela(page).getByLabel("Para confirmar, digite Vale do Cedro").fill("Vale do Cedro");
  await janela(page).getByRole("button", { name: "Restaurar o backup" }).click();
  await expect(janela(page).getByRole("alert")).toHaveText(
    "O arquivo deste backup não está mais na pasta da máquina.",
  );
  await expect(janela(page).getByLabel("Para confirmar, digite Vale do Cedro")).toHaveValue("Vale do Cedro");
  await expect(janela(page).getByRole("button", { name: "Restaurar o backup" })).toBeEnabled();
  await expect(linha(page, "sumiu")).toContainText("Pronto");
  expect(vezes).toBe(1);
  expect(falso.mudancas).toEqual([]);
});

test("copiando não restaura nem apaga; falhou só apaga", async ({ page }) => {
  await abrir(page);
  await backupsFalsos(page, {
    lista: [
      backup({ status: "failed", failure: "copia_falhou", sizeBytes: null, note: "quebrado" }),
      backup({ kind: "manual", status: "creating", sizeBytes: null, note: "copiando" }),
    ],
  });
  await aba(page);
  await expect(linha(page, "copiando").getByRole("button", { name: "Restaurar" })).toHaveCount(0);
  await expect(linha(page, "copiando").getByRole("button", { name: "Apagar" })).toBeDisabled();
  await expect(linha(page, "quebrado").getByRole("button", { name: "Restaurar" })).toHaveCount(0);
  await expect(linha(page, "quebrado").getByRole("button", { name: "Apagar" })).toBeEnabled();
});
