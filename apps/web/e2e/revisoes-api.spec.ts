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

// Rodada 3: com o servidor ligado, a API só responde depois que ele reinicia de verdade. Um mundo
// grande passa dos 30 s em que o Next cortava o repasse; e voltar com rascunho novo pede outra confirmação.
test("publicar e voltar com o servidor ligado esperam o reinício real", async ({ page }) => {
  test.setTimeout(150_000);
  const nomeLigado = "Mundo ligado das revisões";
  await page.goto("/entrar");
  await page.getByLabel("Usuário").fill(dono.username);
  await page.getByLabel("Senha").fill(dono.password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/servidores$/);

  await page.getByRole("link", { name: "Criar servidor" }).first().click();
  await page.getByLabel("Nome").fill(nomeLigado);
  await page.getByRole("checkbox", { name: /licença de uso do Minecraft/ }).check();
  await page.getByRole("button", { name: "Criar servidor" }).click();
  await expect(page).toHaveURL(/\/servidores\/[0-9a-f-]{36}$/);
  const uuid = page.url().split("/").pop() ?? "";
  await fetch(arquivo(uuid), {
    method: "POST",
    body: `motd=Mundo de teste\nmax-players=20\nrcon.password=${senhaAntiga}\n`,
  });
  await expect(page.locator("h1 + .status")).toHaveText("Ligado", { timeout: 20_000 });

  // O Wings de teste demora 35 s a mais para ligar depois do reinício.
  await fetch(`${wings}/e2e/lento?ms=35000`, { method: "POST" });
  try {
    await page.getByRole("link", { name: "Configurações" }).click();
    await page.getByLabel("Valor de max-players").fill("12");
    await botao(page, "Salvar rascunho").click();
    await expect(page.getByText(/Há um rascunho salvo/)).toBeVisible();
    await botao(page, "Publicar").click();
    const dialogo = page.getByRole("dialog");
    await dialogo.getByRole("button", { name: "Publicar" }).click();
    await expect(dialogo.getByRole("button", { name: "Aplicando…" })).toBeDisabled();
    await expect(
      page.getByText("Publicado como revisão 2. O servidor reiniciou com as mudanças."),
    ).toBeVisible({
      timeout: 70_000,
    });
    // O topo já diz Ligado, sem esperar a leitura de 5 s.
    await expect(page.locator("h1 + .status")).toHaveText("Ligado", { timeout: 2_000 });
  } finally {
    await fetch(`${wings}/e2e/lento?ms=0`, { method: "POST" });
  }

  // Voltar: outra aba salva um rascunho depois da prévia, e a API pede para conferir de novo.
  await page.getByRole("link", { name: "Revisões", exact: true }).click();
  await page
    .getByRole("row")
    .filter({ has: page.getByText("Revisão 1", { exact: true }) })
    .getByRole("button", { name: "Ver" })
    .click();
  await botao(page, "Voltar para esta").click();
  const voltar = page.getByRole("dialog");
  await expect(voltar).toContainText("O painel cria a revisão 3");
  const outra = await page.context().newPage();
  await outra.goto(`/servidores/${uuid}/configuracoes`);
  await outra.getByLabel("Valor de motd").fill("Mudado na outra aba");
  await botao(outra, "Salvar rascunho").click();
  await expect(outra.getByText(/Há um rascunho salvo/)).toBeVisible();
  await outra.close();
  await voltar.getByRole("button", { name: "Voltar para a revisão 1" }).click();
  await expect(voltar.getByText("Algo mudou depois que você abriu esta janela.")).toBeVisible();
  await voltar.getByRole("button", { name: "Voltar para a revisão 1" }).click();
  await expect(page.getByText("Pronto: a revisão 3 usa as configurações da revisão 1.")).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.locator("h1 + .status")).toHaveText("Ligado", { timeout: 2_000 });
  await expect(page.locator("body")).not.toContainText("senha-");
  const disco = await (await fetch(arquivo(uuid))).text();
  expect(disco).toContain("max-players=20");
  expect(disco).toContain(`rcon.password=${senhaAntiga}`);

  await page.getByRole("link", { name: "Resumo" }).click();
  await page.getByRole("button", { name: "Apagar servidor" }).click();
  const apagar = page.getByRole("dialog", { name: "Apagar servidor?" });
  await apagar.getByRole("textbox").fill(nomeLigado);
  await apagar.getByRole("button", { name: "Apagar servidor" }).click();
  await expect(page).toHaveURL(/\/servidores$/);
});
