import { expect, type Page, test } from "@playwright/test";
import { arquivoGerenciado, revisoesFalsas } from "./revisoes";
import { abrir, fotos } from "./servidor";

const botao = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function configuracoes(page: Page, opcoes: { maquinaFora?: boolean } = {}) {
  await abrir(page);
  await revisoesFalsas(page, opcoes);
  await page.getByRole("link", { name: "Configurações" }).click();
  await expect(page.getByText("Estes são os valores da revisão 1")).toBeVisible();
}

test("salvar e descartar o rascunho sem mudar o servidor", async ({ page }) => {
  await configuracoes(page);
  await expect(page.getByText("Nada novo para salvar.")).toBeVisible();
  await fotos(page, "21-configuracoes");
  await page.getByLabel("Memória").selectOption({ label: "6 GB" });
  await page.getByLabel("Limite de CPU, em % (opcional)").fill("150");
  await expect(page.getByText("Salvar não muda o servidor.")).toBeVisible();
  await botao(page, "Salvar rascunho").click();
  await expect(page.getByText("Rascunho salvo.", { exact: true })).toBeVisible();
  await expect(
    page.getByText(/Há um rascunho salvo .* com 2 mudanças\. O servidor ainda não mudou\./),
  ).toBeVisible();
  await expect(page.getByLabel("Memória")).toHaveValue("6144");
  await fotos(page, "22-rascunho");

  page.once("dialog", (dialog) => dialog.accept());
  await botao(page, "Descartar").click();
  await expect(page.getByText("Rascunho descartado.")).toBeVisible();
  await expect(page.getByText("Estes são os valores da revisão 1")).toBeVisible();
  await expect(page.getByLabel("Memória")).toHaveValue("4096");
});

/** Rascunho com memória, max-players e senha do RCON, publicado como revisão 2. */
async function publicar(page: Page, fotografar = false) {
  const senha = page.getByLabel("Valor de rcon.password");
  await expect(senha).toHaveValue("");
  await expect(senha).toHaveAttribute("type", "password");
  await page.getByLabel("Memória").selectOption({ label: "6 GB" });
  await page.getByLabel("Valor de max-players").fill("12");
  await senha.fill("senha-nova-do-rcon");
  if (fotografar) await fotos(page, "23-propriedades");
  await botao(page, "Salvar rascunho").click();
  await expect(page.getByText(/Há um rascunho salvo .* com 3 mudanças\./)).toBeVisible();
  await expect(senha).toHaveValue("");

  await botao(page, "Publicar").click();
  const dialogo = page.getByRole("dialog");
  await expect(dialogo.getByRole("heading", { name: "Publicar o rascunho?" })).toBeVisible();
  for (const linha of [
    /Memória\s*4 GB\s*6 GB/,
    /max-players\s*20\s*12/,
    /rcon\.password\s*Senha guardada\s*Senha trocada/,
  ])
    await expect(dialogo.getByRole("row", { name: linha })).toBeVisible();
  await expect(dialogo).toContainText("Se o servidor estiver ligado, ele reinicia.");
  await expect(dialogo).not.toContainText("senha-");
  await dialogo.getByLabel("Nota (opcional)").fill("Mais memória para o fim de semana");
  if (fotografar) await fotos(page, "24-publicar");
  await dialogo.getByRole("button", { name: "Publicar" }).click();
  await expect(
    page.getByText("Publicado como revisão 2. O servidor reiniciou com as mudanças."),
  ).toBeVisible();
  await expect(page.getByText("Estes são os valores da revisão 2")).toBeVisible();
}

test("publicar o rascunho sem mostrar senhas", async ({ page }) => {
  await configuracoes(page);
  await publicar(page, true);
});

test("voltar para uma revisão sem mexer no mundo", async ({ page }) => {
  await configuracoes(page);
  await publicar(page);
  await page.getByRole("link", { name: "Revisões" }).click();
  const linha = (n: number) =>
    page.getByRole("row").filter({ has: page.getByText(`Revisão ${n}`, { exact: true }) });
  await expect(linha(2)).toContainText("Memória, max-players");
  await expect(linha(2)).toContainText("Mais memória para o fim de semana");
  await expect(linha(2)).toContainText("No servidor");
  await expect(linha(1)).toContainText("Estado do servidor ao ativar as revisões");
  await fotos(page, "25-revisoes");

  await linha(1).getByRole("button", { name: "Ver" }).click();
  await expect(page.getByRole("heading", { name: "Revisão 1" })).toBeVisible();
  await expect(page.getByText("Senha guardada")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("senha-");
  await botao(page, "Voltar para esta").click();
  const dialogo = page.getByRole("dialog");
  await expect(dialogo.getByRole("heading", { name: "Voltar para a revisão 1?" })).toBeVisible();
  await expect(dialogo).toContainText("O mundo e os arquivos do jogo não mudam");
  await expect(dialogo.getByRole("row", { name: /Memória\s*6 GB\s*4 GB/ })).toBeVisible();
  await fotos(page, "26-voltar");
  await dialogo.getByRole("button", { name: "Voltar para a revisão 1" }).click();
  await expect(page.getByText("Pronto: a revisão 3 usa as configurações da revisão 1.")).toBeVisible();
  await expect(linha(3)).toContainText("Voltou para a revisão 1");
  await expect(linha(3)).toContainText("No servidor");
});

test("revisão que não chegou ao servidor e aplicar de novo", async ({ page }) => {
  await configuracoes(page, { maquinaFora: true });
  await page.getByLabel("Memória").selectOption({ label: "6 GB" });
  await botao(page, "Salvar rascunho").click();
  await botao(page, "Publicar").click();
  await page.getByRole("dialog").getByRole("button", { name: "Publicar" }).click();
  await expect(page.getByText("A revisão foi criada, mas a máquina não respondeu.")).toBeVisible();
  await page.getByRole("link", { name: "Abrir Revisões para aplicar de novo" }).click();
  await expect(page.getByText("A revisão 2 foi publicada, mas ainda não chegou ao servidor.")).toBeVisible();
  await fotos(page, "27-nao-aplicada");
  await botao(page, "Aplicar de novo").click();
  await expect(page.getByText("Revisão 2 aplicada. O servidor reiniciou com as mudanças.")).toBeVisible();
  await expect(page.getByText("ainda não chegou ao servidor")).toHaveCount(0);
});

test("server.properties só para leitura no editor de arquivos", async ({ page }) => {
  await abrir(page);
  await revisoesFalsas(page);
  await arquivoGerenciado(page);
  await page.getByRole("link", { name: "Arquivos" }).click();
  await botao(page, "server.properties").click();
  await expect(page.getByLabel("Conteúdo")).toHaveValue(/max-players=20/);
  await expect(page.getByLabel("Conteúdo")).not.toBeEditable();
  await expect(page.getByText("Somente leitura. Edite pelas Configurações do servidor.")).toBeVisible();
  await expect(botao(page, "Salvar")).toHaveCount(0);
  await fotos(page, "28-arquivo-gerenciado");
  await page.getByRole("link", { name: "Abrir Configurações" }).click();
  await expect(page).toHaveURL(/\/configuracoes$/);
  await expect(page.getByText("Estes são os valores da revisão 1")).toBeVisible();
});
