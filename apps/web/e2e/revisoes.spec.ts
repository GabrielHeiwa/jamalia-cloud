import { expect, type Page, test } from "@playwright/test";
import { arquivoGerenciado, revisoesFalsas } from "./revisoes";
import { abrir, fotos, id } from "./servidor";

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
  await page.getByLabel("Memória").selectOption({ label: "6.144 MiB (6 GB)" });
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
  await page.getByLabel("Memória").selectOption({ label: "6.144 MiB (6 GB)" });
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
    /Memória\s*4\.096 MiB \(4 GB\)\s*6\.144 MiB \(6 GB\)/,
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
  await expect(dialogo.getByRole("row", { name: /Memória\s*6\.144 MiB \(6 GB\)\s*4\.096 MiB \(4 GB\)/ })).toBeVisible();
  await fotos(page, "26-voltar");
  await dialogo.getByRole("button", { name: "Voltar para a revisão 1" }).click();
  await expect(page.getByText("Pronto: a revisão 3 usa as configurações da revisão 1.")).toBeVisible();
  await expect(linha(3)).toContainText("Voltou para a revisão 1");
  await expect(linha(3)).toContainText("No servidor");
});

test("revisão que não chegou ao servidor e aplicar de novo", async ({ page }) => {
  await configuracoes(page, { maquinaFora: true });
  await page.getByLabel("Memória").selectOption({ label: "6.144 MiB (6 GB)" });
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

test("depois de publicar com reinício, o topo já mostra o servidor ligado", async ({ page }) => {
  await page.clock.install();
  await abrir(page);
  await revisoesFalsas(page);
  // O servidor estava ligando; quando a API responde "reiniciou", ele já está ligado.
  const servidor = await page.evaluate((u) => fetch(u).then((r) => r.json()), `/api/v1/servers/${id}`);
  let state = "starting";
  await page.route(`**/api/v1/servers/${id}`, (route) => route.fulfill({ json: { ...servidor, state } }));
  await page.route("**/draft/publish", (route) => {
    state = "running";
    return route.fallback();
  });
  await page.getByRole("link", { name: "Configurações" }).click();
  const topo = page.locator("h1 + .status");
  await expect(topo).toHaveText("Ligando");
  await page.getByLabel("Valor de max-players").fill("12");
  await botao(page, "Salvar rascunho").click();
  await botao(page, "Publicar").click();
  // Relógio parado: a releitura de 5 s não acontece, só a que vem depois de publicar.
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.getByRole("dialog").getByRole("button", { name: "Publicar" }).click();
  await expect(
    page.getByText("Publicado como revisão 2. O servidor reiniciou com as mudanças."),
  ).toBeVisible();
  await expect(topo).toHaveText("Ligado");
});

// Rodada 2 (#43): a tela aceita os valores que a API aceita.
test("aceita os limites da API, como 125% de CPU e 1536 MiB de disco", async ({ page }) => {
  await abrir(page);
  await revisoesFalsas(page, { config: { cpuPercent: 125, diskMb: 1536 } });
  await page.getByRole("link", { name: "Configurações" }).click();
  const [cpu, disco] = [page.getByLabel(/Limite de CPU/), page.getByLabel(/Limite de disco/)];
  await expect(cpu).toHaveValue("125");
  await page.getByLabel("Memória").selectOption({ label: "6.144 MiB (6 GB)" });
  await botao(page, "Salvar rascunho").click();
  await expect(page.getByText("Rascunho salvo.", { exact: true })).toBeVisible();
  await cpu.fill("135");
  await disco.fill("1537");
  await botao(page, "Salvar rascunho").click();
  await expect(page.getByText(/Há um rascunho salvo .* com 3 mudanças\./)).toBeVisible();
  await expect(cpu).toHaveValue("135");
  await expect(disco).toHaveValue("1537");
  await fotos(page, "31-limites-da-api");
});

// Rodada 2 (editor, antes no #44): senha não aparece ao renomear e chave repetida não salva.
test("renomear uma senha nova não mostra o que foi digitado", async ({ page }) => {
  await configuracoes(page);
  await botao(page, "Adicionar chave").click();
  const chave = page.getByLabel("Chave", { exact: true }).last();
  await chave.fill("plugin.password");
  const senha = page.getByLabel("Valor de plugin.password");
  await expect(senha).toHaveAttribute("type", "password");
  await senha.fill("segredo-do-plugin");
  await chave.fill("plugin");
  const valor = page.getByLabel("Valor de plugin", { exact: true });
  await expect(valor).toHaveAttribute("type", "text");
  await expect(valor).toHaveValue("");
  await fotos(page, "33-renomear-senha");
});

test("chave repetida avisa e não salva", async ({ page }) => {
  await configuracoes(page);
  const salvar = botao(page, "Salvar rascunho");
  await botao(page, "Adicionar chave").click();
  await page.getByLabel("Chave", { exact: true }).last().fill("rcon.password");
  await expect(
    page.getByText("A chave rcon.password aparece duas vezes. Deixe só uma linha com ela."),
  ).toBeVisible();
  await page.getByLabel("Chave", { exact: true }).last().fill("motd");
  await page.getByLabel("Valor de motd").last().fill("Outro nome");
  await expect(page.getByText("A chave motd aparece duas vezes.")).toBeVisible();
  await expect(page.getByLabel("Chave", { exact: true }).last()).toHaveAttribute("aria-invalid", "true");
  await expect(salvar).toBeDisabled();
  await fotos(page, "34-chave-repetida");
  await page.getByRole("button", { name: "Remover motd" }).first().click();
  await expect(page.getByText("aparece duas vezes")).toHaveCount(0);
  await salvar.click();
  await expect(page.getByText(/Há um rascunho salvo .* com 1 mudança\./)).toBeVisible();
  await expect(page.getByLabel("Valor de motd")).toHaveValue("Outro nome");
});

// Rodada 2 (#44): Publicar manda a versão da prévia que mostrou; se ela mudou, mostra a nova.
test("rascunho que muda com a janela aberta pede nova confirmação", async ({ page }) => {
  await abrir(page);
  const falso = await revisoesFalsas(page);
  await page.getByRole("link", { name: "Configurações" }).click();
  await page.getByLabel("Memória").selectOption({ label: "6.144 MiB (6 GB)" });
  await botao(page, "Salvar rascunho").click();
  await expect(page.getByText(/Há um rascunho salvo .* com 1 mudança\./)).toBeVisible();
  await botao(page, "Publicar").click();
  const dialogo = page.getByRole("dialog");
  await expect(dialogo.getByRole("row", { name: /Memória\s*4\.096 MiB \(4 GB\)\s*6\.144 MiB \(6 GB\)/ })).toBeVisible();
  await expect(dialogo.getByRole("row", { name: /Limite de CPU/ })).toHaveCount(0);

  falso.editarPorFora({ memoryMb: 6144, cpuPercent: 170 });
  await dialogo.getByRole("button", { name: "Publicar" }).click();
  await expect(
    dialogo.getByText("O rascunho mudou depois que você abriu esta janela. Confira a prévia nova"),
  ).toBeVisible();
  await expect(dialogo.getByRole("row", { name: /Limite de CPU\s*Padrão\s*170%/ })).toBeVisible();
  await expect(page.getByText("Publicado como revisão")).toHaveCount(0);
  await fotos(page, "35-previa-nova");

  await dialogo.getByRole("button", { name: "Publicar" }).click();
  await expect(
    page.getByText("Publicado como revisão 2. O servidor reiniciou com as mudanças."),
  ).toBeVisible();
  await expect(page.getByLabel(/Limite de CPU/)).toHaveValue("170");
});

test("a prévia explica o efeito, inclusive o que ficou pendente", async ({ page }) => {
  const pendente =
    "O servidor ainda está na revisão 1: a revisão 2 não chegou a ele, e o que ficou pendente entra junto.";
  await abrir(page);
  await revisoesFalsas(page, { motivos: [pendente] });
  await page.getByRole("link", { name: "Configurações" }).click();
  await page.getByLabel("Valor de max-players").fill("12");
  await botao(page, "Salvar rascunho").click();
  await expect(page.getByText(/Há um rascunho salvo .* com 1 mudança\./)).toBeVisible();
  await botao(page, "Publicar").click();
  await expect(page.getByRole("dialog").getByText(pendente)).toBeVisible();
  await fotos(page, "36-motivos");
});

// Rodada 2 (#45): a lista diz o que mudou mesmo quando foi só uma senha ou o build do Paper.
test("lista de revisões mostra senha trocada e build do Paper", async ({ page }) => {
  await configuracoes(page);
  const linha = (n: number) =>
    page.getByRole("row").filter({ has: page.getByText(`Revisão ${n}`, { exact: true }) });
  const dialogo = page.getByRole("dialog");
  await page.getByLabel("Valor de rcon.password").fill("senha-nova-do-rcon");
  await botao(page, "Salvar rascunho").click();
  await botao(page, "Publicar").click();
  await dialogo.getByRole("button", { name: "Publicar" }).click();
  await expect(page.getByText("Publicado como revisão 2.")).toBeVisible();
  await page.getByLabel("Versão do Minecraft").selectOption("1.21.1");
  await botao(page, "Salvar rascunho").click();
  await botao(page, "Publicar").click();
  await dialogo.getByText("Entendo que voltar para uma versão mais antiga").click();
  await dialogo.getByRole("button", { name: "Publicar" }).click();
  await expect(page.getByText("Publicado como revisão 3.")).toBeVisible();

  await page.getByRole("link", { name: "Revisões" }).click();
  await expect(linha(2)).toContainText("Senha trocada (o valor não aparece)");
  await expect(linha(3)).toContainText("Versão do Minecraft, Build do Paper");
  await expect(page.getByText("Nada mudou")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("senha-");
  await fotos(page, "37-senha-trocada");
});

// Rodada 2 (#45 e #43): Voltar manda a versão da prévia, e Configurações diz o que está no servidor.
test("voltar com prévia velha mostra a nova e pede nova confirmação", async ({ page }) => {
  await abrir(page);
  const falso = await revisoesFalsas(page, { maquinaFora: true });
  await page.getByRole("link", { name: "Configurações" }).click();
  await page.getByLabel("Memória").selectOption({ label: "6.144 MiB (6 GB)" });
  await botao(page, "Salvar rascunho").click();
  await botao(page, "Publicar").click();
  await page.getByRole("dialog").getByRole("button", { name: "Publicar" }).click();
  await expect(page.getByText("A revisão foi criada, mas a máquina não respondeu.")).toBeVisible();
  await page.reload();
  await expect(page.getByText("O servidor ainda usa a revisão 1: a 2 não chegou a ele.")).toBeVisible();
  await fotos(page, "38-servidor-na-revisao-1");

  await page.getByRole("link", { name: "Abrir Revisões para aplicar de novo" }).click();
  const linha = (n: number) =>
    page.getByRole("row").filter({ has: page.getByText(`Revisão ${n}`, { exact: true }) });
  await linha(1).getByRole("button", { name: "Ver" }).click();
  await botao(page, "Voltar para esta").click();
  const dialogo = page.getByRole("dialog");
  await expect(dialogo.getByRole("row", { name: /Memória\s*6\.144 MiB \(6 GB\)\s*4\.096 MiB \(4 GB\)/ })).toBeVisible();
  falso.aplicarPorFora();
  await dialogo.getByRole("button", { name: "Voltar para a revisão 1" }).click();
  await expect(dialogo.getByText("Algo mudou depois que você abriu esta janela.")).toBeVisible();
  await expect(linha(2)).toContainText("No servidor");
  await expect(page.getByText("Pronto: a revisão")).toHaveCount(0);
  await fotos(page, "39-voltar-previa-nova");
  await dialogo.getByRole("button", { name: "Voltar para a revisão 1" }).click();
  await expect(page.getByText("Pronto: a revisão 3 usa as configurações da revisão 1.")).toBeVisible();
});

// Rodada 3 (contrato do #34): a prévia de voltar traz baseRevision, e publicar e voltar esperam o reinício.
const linhaDe = (page: Page, n: number) =>
  page.getByRole("row").filter({ has: page.getByText(`Revisão ${n}`, { exact: true }) });

test("voltar usa a revisão base da prévia, mesmo com a lista velha", async ({ page }) => {
  await abrir(page);
  const falso = await revisoesFalsas(page);
  falso.publicarPorFora({ memoryMb: 6144 });
  await page.getByRole("link", { name: "Revisões" }).click();
  await expect(linhaDe(page, 2)).toContainText("No servidor");
  falso.publicarPorFora({ memoryMb: 8192 });
  await linhaDe(page, 1).getByRole("button", { name: "Ver" }).click();
  await botao(page, "Voltar para esta").click();
  const dialogo = page.getByRole("dialog");
  await expect(dialogo).toContainText("O painel cria a revisão 4");
  await expect(dialogo.getByRole("row", { name: /Memória\s*8\.192 MiB \(8 GB\)\s*4\.096 MiB \(4 GB\)/ })).toBeVisible();
  await dialogo.getByRole("button", { name: "Voltar para a revisão 1" }).click();
  await expect(page.getByText("Pronto: a revisão 4 usa as configurações da revisão 1.")).toBeVisible();
  await expect(page.getByText("Algo mudou")).toHaveCount(0);
});

test("publicar com reinício avisa que o painel espera o servidor ligar", async ({ page }) => {
  await abrir(page);
  await revisoesFalsas(page, { demora: 2_000 });
  await page.getByRole("link", { name: "Configurações" }).click();
  await page.getByLabel("Valor de max-players").fill("12");
  await botao(page, "Salvar rascunho").click();
  await expect(page.getByText(/Há um rascunho salvo/)).toBeVisible();
  await botao(page, "Publicar").click();
  const dialogo = page.getByRole("dialog");
  await dialogo.getByRole("button", { name: "Publicar" }).click();
  await expect(dialogo.getByRole("status")).toContainText("o painel espera ele reiniciar");
  await expect(dialogo.getByRole("button", { name: "Aplicando…" })).toBeDisabled();
  await fotos(page, "42-publicar-esperando");
  await expect(
    page.getByText("Publicado como revisão 2. O servidor reiniciou com as mudanças."),
  ).toBeVisible();
});

test("voltar que não chega ao servidor fecha a janela e oferece aplicar de novo", async ({ page }) => {
  await abrir(page);
  const falso = await revisoesFalsas(page, { maquinaFora: true });
  falso.publicarPorFora({ memoryMb: 6144 });
  await page.getByRole("link", { name: "Revisões" }).click();
  await linhaDe(page, 1).getByRole("button", { name: "Ver" }).click();
  await botao(page, "Voltar para esta").click();
  await page.getByRole("dialog").getByRole("button", { name: "Voltar para a revisão 1" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByText("A revisão foi criada, mas a máquina não respondeu.")).toBeVisible();
  await expect(page.getByText("A revisão 3 foi publicada, mas ainda não chegou ao servidor.")).toBeVisible();
  await fotos(page, "43-voltar-sem-maquina");
  await botao(page, "Aplicar de novo").click();
  await expect(linhaDe(page, 3)).toContainText("No servidor");
});
