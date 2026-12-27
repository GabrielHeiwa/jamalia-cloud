import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir, fotos, id } from "./servidor";

const botao = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function configuracoes(page: Page) {
  await abrir(page);
  await revisoesFalsas(page);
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
  await page.getByLabel("Memória").selectOption({ label: "6 GB" });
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
  await page.getByLabel("Memória").selectOption({ label: "6 GB" });
  await botao(page, "Salvar rascunho").click();
  await expect(page.getByText(/Há um rascunho salvo .* com 1 mudança\./)).toBeVisible();
  await botao(page, "Publicar").click();
  const dialogo = page.getByRole("dialog");
  await expect(dialogo.getByRole("row", { name: /Memória\s*4 GB\s*6 GB/ })).toBeVisible();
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
