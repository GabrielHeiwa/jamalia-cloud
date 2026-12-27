import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir, fotos } from "./servidor";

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
