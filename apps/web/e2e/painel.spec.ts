import { expect, test } from "@playwright/test";
import { capturar } from "./capturar";
import { maquinasReais } from "./maquinas";

// Fluxo da etapa 1: criar a conta do dono, ver as máquinas, criar um servidor, ligar, desligar e apagar.
// Tudo usa a API real; do outro lado dela fica o Wings de teste (e2e/wings-falso.cjs), que anota cada
// pedido para o teste conferir o que a API mandou para a máquina.
const dono = { username: "dono", password: "uma-senha-bem-longa-2026" };
const setupToken = process.env.JAMALIA_E2E_SETUP_TOKEN ?? "";
const wings = `http://127.0.0.1:${process.env.JAMALIA_E2E_WINGS_PORT}`;
type Pedido = { acao: string; uuid: string; action?: string; arquivo?: string; eula?: boolean };
async function pedidos(uuid: string) {
  const todos = (await (await fetch(`${wings}/e2e/pedidos`)).json()) as Pedido[];
  return todos.filter((p) => p.uuid === uuid);
}

test.describe.configure({ mode: "serial" });

test("sem login, o painel manda para a tela de entrar", async ({ page }) => {
  const response = await page.goto("/maquinas");
  await expect(page).toHaveURL(/\/entrar$/);
  // Cabeçalhos de segurança: o painel não abre dentro de outro site e só carrega o que é dele.
  const headers = response?.headers() ?? {};
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(headers["x-content-type-options"]).toBe("nosniff");
});

test("banco fora do ar: mostra o erro com tentar de novo, sem mandar para o login", async ({ page }) => {
  const fora = { error: "banco_indisponivel", message: "O banco de dados está fora do ar. Tente de novo." };
  await page.route("**/api/v1/auth/**", (route) => route.fulfill({ status: 503, json: fora }));
  await page.goto("/servidores");
  await expect(page.locator(".notice-error")).toContainText(fora.message);
  await expect(page).toHaveURL(/\/servidores$/);

  await page.goto("/entrar");
  await expect(page.locator(".notice-error")).toContainText(fora.message);
  await expect(page.getByRole("heading", { name: "Entrar no painel" })).toHaveCount(0);

  await page.unroute("**/api/v1/auth/**");
  await page.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(page.getByRole("heading", { name: "Crie a conta do dono" })).toBeVisible();
});

test("primeiro uso: cria a conta do dono e entra", async ({ page }) => {
  // Sem o código o teste falha com aviso, em vez de ser pulado em silêncio.
  if (!setupToken) throw new Error("Defina JAMALIA_E2E_SETUP_TOKEN (o scripts/e2e-web.sh já define).");
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Crie a conta do dono" })).toBeVisible();
  await capturar(page, "01-criar-conta");

  await page.getByLabel("Código de instalação").fill(setupToken);
  await page.getByLabel("Usuário").fill(dono.username);
  await page.getByLabel("Senha", { exact: true }).fill(dono.password);
  await page.getByLabel("Repita a senha").fill("outra-senha-qualquer");
  await page.getByRole("button", { name: "Criar conta e entrar" }).click();
  await expect(page.locator(".notice-error")).toHaveText("As duas senhas não são iguais.");

  await page.getByLabel("Repita a senha").fill(dono.password);
  await page.getByRole("button", { name: "Criar conta e entrar" }).click();
  await expect(page).toHaveURL(/\/servidores$/);
  await expect(page.getByRole("heading", { name: "Nenhum servidor ainda" })).toBeVisible();
  await expect(page.getByTestId("aviso-simulado")).toHaveCount(0);
  await capturar(page, "03-servidores-vazio");
});

test("sair e entrar de novo com usuário e senha", async ({ page }) => {
  await page.goto("/entrar");
  await expect(page.getByRole("heading", { name: "Entrar no painel" })).toBeVisible();
  await page.getByLabel("Usuário").fill(dono.username);
  await page.getByLabel("Senha").fill("senha-errada-123456");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.locator(".notice-error")).toBeVisible();
  await capturar(page, "02-entrar-erro");

  await page.getByLabel("Senha").fill(dono.password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/servidores$/);

  await page.getByRole("button", { name: "Sair" }).click();
  await expect(page).toHaveURL(/\/entrar$/);
  await page.goto("/servidores");
  await expect(page).toHaveURL(/\/entrar$/);
});

// Novo (E1-06 real): cadastra as duas máquinas que o teste seguinte espera ver na lista.
test("máquinas reais: cadastrar, baixar o config.yml e ver o Wings respondendo", async ({ page }) => {
  test.setTimeout(60_000);
  await maquinasReais(page, async (p) => {
    await p.goto("/entrar");
    await p.getByLabel("Usuário").fill(dono.username);
    await p.getByLabel("Senha").fill(dono.password);
    await p.getByRole("button", { name: "Entrar" }).click();
    await expect(p).toHaveURL(/\/servidores$/);
  });
});

test("máquinas, criar servidor, ligar, reiniciar, desligar e apagar", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/entrar");
  await page.getByLabel("Usuário").fill(dono.username);
  await page.getByLabel("Senha").fill(dono.password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/servidores$/);

  // E1-06: lista de máquinas com o estado de cada uma.
  await page.getByRole("link", { name: "Máquinas" }).click();
  const maquinas = page.getByTestId("maquina");
  await expect(maquinas).toHaveCount(2);
  await expect(maquinas.filter({ hasText: "Máquina principal" })).toContainText("Respondendo");
  await expect(maquinas.filter({ hasText: "Máquina da sala" })).toContainText("Sem resposta");
  await capturar(page, "04-maquinas");

  // E1-07 e E1-08: criar servidor. A EULA começa desmarcada; sem ela o servidor é criado, mas não liga.
  await page.getByRole("link", { name: "Servidores" }).click();
  await page.getByRole("link", { name: "Criar servidor" }).first().click();
  await expect(page.getByRole("heading", { name: "Criar servidor" })).toBeVisible();
  const eula = page.getByRole("checkbox", { name: /licença de uso do Minecraft/ });
  const criar = page.getByRole("button", { name: "Criar servidor" });
  await expect(eula).not.toBeChecked();
  await expect(page.getByRole("radio", { name: /Máquina da sala/ })).toBeDisabled();
  await page.getByLabel("Nome").fill("Mundo dos amigos");
  await expect(page.getByTestId("endereco-previsto")).toContainText("203.0.113.10:25565");
  await capturar(page, "05-criar-servidor");

  await expect(criar).toBeEnabled();
  await criar.click();

  // E1-09: página do servidor com o estado atual e ligar, desligar e reiniciar.
  await expect(page).toHaveURL(/\/servidores\/[0-9a-f-]{36}$/);
  const uuid = page.url().split("/").pop() ?? "";
  const estado = page.locator("h1 + .status");
  await expect(estado).toHaveText("Instalando");
  await expect(page.getByTestId("endereco")).toHaveText("203.0.113.10:25565");
  await capturar(page, "06-servidor-instalando", { celular: false });

  // E1-08: instalado sem o aceite, a janela pede a EULA. "Agora não" e Ligar não ligam o servidor.
  const janela = page.getByRole("dialog", { name: "Aceitar a EULA do Minecraft?" });
  await expect(estado).toHaveText("Aguardando EULA", { timeout: 15_000 });
  await expect(janela).toBeVisible();
  await capturar(page, "06b-janela-eula", { celular: false, inteira: false });
  await janela.getByRole("button", { name: "Agora não" }).click();
  await expect(janela).toBeHidden();
  const ligar = page.getByRole("button", { name: "Ligar", exact: true });
  await ligar.click();
  await expect(janela).toBeVisible();
  await janela.getByRole("button", { name: "Agora não" }).click();
  await expect(estado).toHaveText("Aguardando EULA");
  expect(await pedidos(uuid)).toEqual([{ acao: "criar", uuid, ligarAoInstalar: false }]);

  await ligar.click();
  await janela.getByRole("button", { name: "Aceito e quero ligar" }).click();
  await expect(janela).toBeHidden();
  await expect(estado).toHaveText("Ligando");
  await expect(estado).toHaveText("Ligado", { timeout: 15_000 });
  await capturar(page, "07-servidor-ligado");

  await page.getByRole("button", { name: "Reiniciar" }).click();
  await expect(estado).not.toHaveText("Ligado");
  await expect(estado).toHaveText("Ligado", { timeout: 20_000 });

  await page.getByRole("button", { name: "Desligar" }).click();
  await expect(estado).toHaveText("Desligando");
  await expect(estado).toHaveText("Desligado", { timeout: 15_000 });

  await page.getByRole("link", { name: "Servidores" }).first().click();
  await expect(page.getByTestId("servidor")).toContainText("Mundo dos amigos");
  await capturar(page, "08-servidores");

  // G-06: apagar só depois de digitar o nome do servidor.
  await page.getByRole("link", { name: "Mundo dos amigos" }).click();
  await page.getByRole("button", { name: "Apagar servidor" }).click();
  const dialogo = page.getByRole("dialog", { name: "Apagar servidor?" });
  const confirmar = dialogo.getByRole("button", { name: "Apagar servidor" });
  await expect(confirmar).toBeDisabled();
  await dialogo.getByRole("textbox").fill("Mundo");
  await expect(confirmar).toBeDisabled();
  await dialogo.getByRole("textbox").fill("Mundo dos amigos");
  await expect(confirmar).toBeEnabled();
  await capturar(page, "09-confirmar-apagar", { celular: false, inteira: false });
  await confirmar.click();
  await expect(page).toHaveURL(/\/servidores$/);
  await expect(page.getByRole("heading", { name: "Nenhum servidor ainda" })).toBeVisible();

  // O que a API pediu à máquina, em ordem: só liga depois de gravar o aceite no eula.txt.
  expect(await pedidos(uuid)).toEqual([
    { acao: "criar", uuid, ligarAoInstalar: false },
    { acao: "gravar", uuid, arquivo: "eula.txt", eula: true },
    { acao: "energia", uuid, action: "start" },
    { acao: "energia", uuid, action: "restart" },
    { acao: "energia", uuid, action: "stop" },
    { acao: "apagar", uuid },
  ]);
});
