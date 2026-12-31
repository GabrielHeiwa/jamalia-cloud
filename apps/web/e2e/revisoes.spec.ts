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
