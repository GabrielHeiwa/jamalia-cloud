// Só usa as respostas locais do próprio e2e do painel.
import { test, expect } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir } from "./servidor";
test.use({ trace:"off", video:"off", screenshot:"off" });
test("unidade explícita em MiB nas opções, comparação e histórico", async ({ page, baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  await abrir(page);
  await revisoesFalsas(page, { config: { memoryMb: 1025 } });
  await page.getByRole("link",{name:"Configurações"}).click();
  const option = page.locator('#memoria option[value="1024"]');
  await expect(option).toHaveCount(1);
  const antes = await option.innerText();
  await page.getByLabel("Memória").selectOption("1024");
  await page.getByRole("button",{name:"Salvar rascunho"}).click();
  await page.getByRole("button",{name:"Publicar",exact:true}).click();
  const dialogo=page.getByRole("dialog");
  const depois = await dialogo.getByRole("row").filter({hasText:"Memória"}).locator("td").last().innerText();
  await dialogo.getByRole("button",{name:"Publicar"}).click();
  await expect(page.getByText("Publicado como revisão 2.")).toBeVisible();
  await page.getByRole("link",{name:"Revisões"}).click();
  await page.getByRole("row").filter({has:page.getByText("Revisão 2",{exact:true})}).getByRole("button",{name:"Ver"}).click();
  await expect(page.getByRole("heading",{name:"Revisão 2",exact:true})).toBeVisible();
  const historico=await page.locator("dt").filter({hasText:/^Memória$/}).locator("xpath=following-sibling::dd[1]").innerText({timeout:3500});
  console.log("QA 1024 MiB, opção",antes,"prévia",depois,"histórico",historico);
  for(const v of [antes,depois,historico]) expect.soft(v).toMatch(/1\.?024\s*MiB/);
});
