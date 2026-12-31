import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir } from "./servidor";

// Revisor, rodada 5. Cobre a mutação 16 do painel: "Aplicar de novo" pela janela de confirmação
// (depois de um 409 com a prévia nova) e a máquina sem memória livre. A tela precisa dizer que a
// revisão continua pendente e o que fazer, igual ao caminho do botão do aviso (revisoes-correcoes.spec.ts).
const botao = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const DISCO =
  "O server.properties da máquina está diferente da revisão: o painel reescreve e o servidor reinicia.";
const SEM_MEMORIA = "A máquina não tem memória livre para este servidor.";

test("QA5 M16 • aplicar de novo pela janela, sem memória livre, diz que a revisão continua pendente", async ({
  page,
}) => {
  await abrir(page);
  await revisoesFalsas(page, { maquinaFora: true });
  await page.getByRole("link", { name: "Configurações" }).click();
  await page.getByLabel(/Limite de CPU/).fill("125");
  await botao(page, "Salvar rascunho").click();
  await botao(page, "Publicar").click();
  await page.getByRole("dialog").getByRole("button", { name: "Publicar" }).click();
  await page.getByRole("link", { name: "Abrir Revisões para aplicar de novo" }).click();
  await expect(page.getByText("A revisão 2 foi publicada, mas ainda não chegou ao servidor.")).toBeVisible();

  const enviados: { revision?: number; version?: string }[] = [];
  await page.route("**/revisions/apply", (route) => {
    const corpo = route.request().postDataJSON() ?? {};
    enviados.push(corpo);
    // 2º pedido (com a version da prévia nova): a máquina ficou sem memória livre.
    if (corpo.version === "disco-1")
      return route.fulfill({ status: 409, json: { error: "memoria_insuficiente", message: SEM_MEMORIA } });
    // 1º pedido: o efeito mudou no disco, a API manda a prévia nova e não aplica nada.
    return route.fulfill({
      status: 409,
      json: {
        error: "previa_desatualizada",
        message: "A revisão pendente ou o efeito mudou. Veja de novo.",
        preview: {
          changes: [{ kind: "setting", key: "cpuPercent", change: "changed", from: null, to: 125 }],
          needs: "restart",
          reasons: [DISCO],
          downgrade: false,
          baseRevision: 2,
          version: "disco-1",
        },
      },
    });
  });

  await botao(page, "Aplicar de novo").click();
  const dialogo = page.getByRole("dialog", { name: "Aplicar a revisão 2?" });
  await expect(dialogo).toContainText("O efeito da revisão 2 mudou depois da publicação");
  await dialogo.getByRole("button", { name: "Aplicar a revisão 2" }).click();
  const erro = dialogo.getByRole("alert");
  await expect(erro).toContainText(SEM_MEMORIA);
  await expect(erro).toContainText("A revisão 2 continua pendente: diminua a memória");
  await expect(page.getByText(/Revisão \d+ aplicada/)).toHaveCount(0);
  expect(enviados).toEqual([{ revision: 2 }, { revision: 2, version: "disco-1" }]);
});
