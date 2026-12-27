import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir, fotos } from "./servidor";

// Rodada 5: "Aplicar de novo" manda a revisão que a tela mostra. Se outra publicação entrou ou o efeito
// mudou, a API responde 409 com a prévia nova e não aplica nada; a tela pede nova confirmação.
const botao = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const REINICIA = "Se o servidor estiver ligado, ele reinicia. Quem estiver jogando sai por alguns segundos.";
const DISCO =
  "O server.properties da máquina está diferente da revisão: o painel reescreve e o servidor reinicia.";
const cpu = (to: number) => ({ kind: "setting", key: "cpuPercent", change: "changed", from: null, to });

/** 409 `previa_desatualizada` do contrato da rodada 5: a prévia da revisão pendente de agora. */
const previaNova = (baseRevision: number, version: string, extra: object = {}) => ({
  status: 409,
  json: {
    error: "previa_desatualizada",
    message: "A revisão pendente ou o efeito mudou. Veja de novo.",
    preview: {
      changes: [cpu(150)],
      needs: "live",
      reasons: [],
      downgrade: false,
      baseRevision,
      version,
      ...extra,
    },
  },
});

/** Publica um limite de CPU que não chega ao servidor: a revisão 2 fica pendente. */
async function pendente(page: Page) {
  await abrir(page);
  const falsa = await revisoesFalsas(page, { maquinaFora: true });
  await page.getByRole("link", { name: "Configurações" }).click();
  await page.getByLabel(/Limite de CPU/).fill("125");
  await botao(page, "Salvar rascunho").click();
  await botao(page, "Publicar").click();
  await page.getByRole("dialog").getByRole("button", { name: "Publicar" }).click();
  await page.getByRole("link", { name: "Abrir Revisões para aplicar de novo" }).click();
  await expect(page.getByText("A revisão 2 foi publicada, mas ainda não chegou ao servidor.")).toBeVisible();
  return falsa;
}

test("aplicar de novo com outra publicação no meio mostra a revisão nova e aplica a que a API diz", async ({
  page,
}) => {
  const falsa = await pendente(page);
  // Outra pessoa, em outro acesso, publica a revisão 3, que também fica pendente.
  falsa.publicarPorFora({ cpuPercent: 150 });
  const enviados: { revision?: number; version?: string }[] = [];
  await page.route("**/revisions/apply", (route) => {
    const corpo = route.request().postDataJSON() ?? {};
    enviados.push(corpo);
    // Como a API: sem `revision`, aplica a pendente de agora; com a revisão velha, 409 sem aplicar.
    if (corpo.revision === undefined || (corpo.revision === 3 && corpo.version === "pendente-3"))
      return route.fallback();
    return route.fulfill(previaNova(3, "pendente-3"));
  });
  await botao(page, "Aplicar de novo").click();
  const dialogo = page.getByRole("dialog", { name: "Aplicar a revisão 3?" });
  await expect(dialogo).toContainText("a revisão pendente agora é a 3, não a 2");
  await expect(dialogo).toContainText("Nada foi aplicado.");
  await expect(dialogo.getByRole("row", { name: /Limite de CPU/ })).toBeVisible();
  await expect(page.getByText(/Revisão \d+ aplicada/)).toHaveCount(0);
  await fotos(page, "51-repetir-outra-publicacao");
  await dialogo.getByRole("button", { name: "Aplicar a revisão 3" }).click();
  await expect(page.getByText("Revisão 3 aplicada. O servidor reiniciou com as mudanças.")).toBeVisible();
  await expect(page.getByText("Revisão 2 aplicada")).toHaveCount(0);
  expect(enviados).toEqual([{ revision: 2 }, { revision: 3, version: "pendente-3" }]);
});

test("aplicar de novo com o efeito mudado no disco pede nova confirmação a cada mudança", async ({
  page,
}) => {
  await pendente(page);
  const enviados: { revision?: number; version?: string }[] = [];
  await page.route("**/revisions/apply", (route) => {
    const corpo = route.request().postDataJSON() ?? {};
    enviados.push(corpo);
    if (corpo.revision === 2 && corpo.version === "disco-2") return route.fallback();
    // 1ª: o arquivo do servidor mudou na máquina (reinicia). 2ª: mudou de novo com a janela aberta.
    const version = enviados.length === 1 ? "disco-1" : "disco-2";
    return route.fulfill(previaNova(2, version, { needs: "restart", reasons: [DISCO] }));
  });
  await botao(page, "Aplicar de novo").click();
  const dialogo = page.getByRole("dialog", { name: "Aplicar a revisão 2?" });
  await expect(dialogo).toContainText("O efeito da revisão 2 mudou depois da publicação");
  await expect(dialogo).toContainText(REINICIA);
  await expect(dialogo).toContainText(DISCO);
  await fotos(page, "52-repetir-efeito-mudou");
  await dialogo.getByRole("button", { name: "Aplicar a revisão 2" }).click();
  await expect(dialogo.getByRole("alert")).toContainText("Algo mudou depois que você abriu esta janela.");
  await expect(page.getByText(/Revisão \d+ aplicada/)).toHaveCount(0);
  await dialogo.getByRole("button", { name: "Aplicar a revisão 2" }).click();
  await expect(page.getByText("Revisão 2 aplicada. O servidor reiniciou com as mudanças.")).toBeVisible();
  expect(enviados).toEqual([
    { revision: 2 },
    { revision: 2, version: "disco-1" },
    { revision: 2, version: "disco-2" },
  ]);
});
