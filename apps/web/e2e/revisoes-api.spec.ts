import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { capturar } from "./capturar";

// Revisões com a API real (sem rotas simuladas): o server.properties fica no disco do Wings de teste,
// a API guarda o histórico num git temporário (REVISIONS_DIR do scripts/e2e-web.sh) e o painel só
// vê a senha mascarada. Roda depois do painel.spec, que cria o dono e a "Máquina principal".
const dono = { username: "dono", password: "uma-senha-bem-longa-2026" };
const wings = `http://127.0.0.1:${process.env.JAMALIA_E2E_WINGS_PORT}`;
const nome = "Mundo das revisões";
// Valores só deste teste: nenhum deles é senha de verdade.
const [senhaAntiga, senhaNova] = ["senha-antiga-do-rcon", "senha-nova-do-rcon"];
const arquivo = (uuid: string) =>
  `${wings}/e2e/arquivo?${new URLSearchParams({ uuid, file: "/server.properties" })}`;
const botao = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("publicar com a API real grava no disco e o painel nunca mostra a senha", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/entrar");
  await page.getByLabel("Usuário").fill(dono.username);
  await page.getByLabel("Senha").fill(dono.password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/servidores$/);

  // Servidor novo sem a EULA: instala e fica desligado, sem ligar o Minecraft.
  await page.getByRole("link", { name: "Criar servidor" }).first().click();
  await page.getByLabel("Nome").fill(nome);
  await page.getByRole("button", { name: "Criar servidor" }).click();
  await expect(page).toHaveURL(/\/servidores\/[0-9a-f-]{36}$/);
  const uuid = page.url().split("/").pop() ?? "";
  // A instalação do Paper deixa o server.properties no disco, como este.
  const original = `motd=Mundo de teste\nmax-players=20\nrcon.password=${senhaAntiga}\n`;
  await fetch(arquivo(uuid), { method: "POST", body: original });
  await expect(page.locator("h1 + .status")).toHaveText("Aguardando EULA", { timeout: 15_000 });
  await page
    .getByRole("dialog", { name: "Aceitar a EULA do Minecraft?" })
    .getByRole("button", { name: "Agora não" })
    .click();

  // Revisão 1 sai do disco; a senha guardada não volta para a tela.
  await page.getByRole("link", { name: "Configurações" }).click();
  await expect(page.getByText("Estes são os valores da revisão 1")).toBeVisible();
  const senha = page.getByLabel("Valor de rcon.password");
  await expect(senha).toHaveValue("");
  await expect(senha).toHaveAttribute("placeholder", "Senha guardada");
  await expect(page.getByLabel("Valor de max-players")).toHaveValue("20");
  await page.getByLabel("Valor de max-players").fill("12");
  await senha.fill(senhaNova);
  await botao(page, "Salvar rascunho").click();
  await expect(page.getByText(/Há um rascunho salvo .* com 2 mudanças\./)).toBeVisible();
  await botao(page, "Publicar").click();
  const dialogo = page.getByRole("dialog");
  await expect(dialogo.getByRole("row", { name: /max-players\s*20\s*12/ })).toBeVisible();
  await expect(
    dialogo.getByRole("row", { name: /rcon\.password\s*Senha guardada\s*Senha trocada/ }),
  ).toBeVisible();
  await dialogo.getByRole("button", { name: "Publicar" }).click();
  await expect(page.getByText(/Publicado como revisão 2\./)).toBeVisible();
  await capturar(page, "40-api-real-publicado");

  await page.getByRole("link", { name: "Revisões", exact: true }).click();
  const linha = page.getByRole("row").filter({ has: page.getByText("Revisão 2", { exact: true }) });
  await expect(linha).toContainText("No servidor");
  await expect(linha).toContainText("max-players");

  // Arquivos: o server.properties abre só para leitura, mascarado, e o download sai sem a senha.
  await page.getByRole("link", { name: "Arquivos" }).click();
  await botao(page, "server.properties").click();
  const conteudo = page.getByLabel("Conteúdo");
  await expect(conteudo).toHaveValue(/max-players=12/);
  await expect(conteudo).toHaveValue(/rcon\.password=\*{8}/);
  await expect(conteudo).not.toBeEditable();
  await capturar(page, "41-api-real-arquivo");
  const [baixado] = await Promise.all([page.waitForEvent("download"), botao(page, "Baixar").click()]);
  const texto = await readFile((await baixado.path()) ?? "", "utf8");
  expect(texto).toContain("max-players=12");
  expect(texto).toContain("rcon.password=********");
  await expect(page.locator("body")).not.toContainText("senha-");
  expect(texto).not.toMatch(/senha-(antiga|nova)/);

  // No disco ficou a senha nova de verdade: a máscara é só no painel.
  const disco = await (await fetch(arquivo(uuid))).text();
  expect(disco).toContain(`rcon.password=${senhaNova}`);
  expect(disco).toContain("max-players=12");
  const pedidos = (
    (await (await fetch(`${wings}/e2e/pedidos`)).json()) as { acao: string; uuid: string; arquivo?: string }[]
  )
    .filter((p) => p.uuid === uuid)
    .map((p) => [p.acao, p.arquivo].filter(Boolean).join(" "));
  expect(pedidos).toEqual(expect.arrayContaining(["gravar server.properties", "sincronizar"]));

  // Limpa: apaga o servidor deste teste, digitando o nome.
  await page.getByRole("link", { name: "Resumo" }).click();
  await page
    .getByRole("dialog", { name: "Aceitar a EULA do Minecraft?" })
    .getByRole("button", { name: "Agora não" })
    .click();
  await page.getByRole("button", { name: "Apagar servidor" }).click();
  const apagar = page.getByRole("dialog", { name: "Apagar servidor?" });
  await apagar.getByRole("textbox").fill(nome);
  await apagar.getByRole("button", { name: "Apagar servidor" }).click();
  await expect(page).toHaveURL(/\/servidores$/);
});
