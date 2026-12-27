import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir, fotos } from "./servidor";

// Rodada 6 (B8 do Revisor, base nos casos T1a e T1b dele): o botão "Aplicar de novo" do aviso fica travado
// enquanto o pedido corre, e a tela nunca mostra o sucesso junto com o aviso de pendência ou com um erro.
const botao = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const PENDENTE = "A revisão 2 foi publicada, mas ainda não chegou ao servidor.";

/** Publica um limite de CPU que não chega ao servidor: a revisão 2 fica pendente. */
async function pendente(page: Page) {
  await abrir(page);
  await revisoesFalsas(page, { maquinaFora: true });
  await page.getByRole("link", { name: "Configurações" }).click();
  await page.getByLabel(/Limite de CPU/).fill("125");
  await botao(page, "Salvar rascunho").click();
  await botao(page, "Publicar").click();
  await page.getByRole("dialog").getByRole("button", { name: "Publicar" }).click();
  await page.getByRole("link", { name: "Abrir Revisões para aplicar de novo" }).click();
  await expect(page.getByText(PENDENTE)).toBeVisible();
}

/**
 * A lista nova demora a chegar depois de aplicar, como quando o servidor ainda está reiniciando: era nesse
 * intervalo que o sucesso aparecia junto com o aviso de que a revisão não tinha chegado.
 */
async function listaLenta(page: Page, depois: () => boolean) {
  await page.route(/\/revisions$/, async (route) => {
    if (depois()) await new Promise((pronto) => setTimeout(pronto, 800));
    return route.fallback();
  });
}

/** Anota, na própria página e a cada mudança, quando o sucesso aparece junto com um aviso vermelho. */
async function vigiar(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { misturou: string[] };
    w.misturou = [];
    const texto = (sel: string) =>
      [...document.querySelectorAll(sel)].map((el) => el.textContent?.trim() ?? "").filter(Boolean);
    new MutationObserver(() => {
      const sucesso = texto("[role=status]").filter((t) => /Revisão \d+ aplicada/.test(t));
      const erro = texto("[role=alert]");
      if (sucesso.length && erro.length) w.misturou.push([...sucesso, ...erro].join(" + "));
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  return () => page.evaluate(() => (window as unknown as { misturou: string[] }).misturou);
}

test("clique duplo em Aplicar de novo manda um pedido só, mostra que está aplicando e só o sucesso no fim", async ({
  page,
}) => {
  await pendente(page);
  const enviados: { revision?: number; version?: string }[] = [];
  let soltar = () => {};
  const segura = new Promise<void>((pronto) => {
    soltar = pronto;
  });
  await page.route("**/revisions/apply", async (route) => {
    enviados.push(route.request().postDataJSON() ?? {});
    // Como a API: um segundo pedido da mesma revisão responde que ela já está no servidor.
    if (enviados.length > 1)
      return route.fulfill({
        status: 409,
        json: { error: "ja_aplicada", message: "A revisão atual já está no servidor." },
      });
    await segura;
    return route.fallback();
  });
  await listaLenta(page, () => enviados.length > 0);
  const misturou = await vigiar(page);

  const aplicar = botao(page, "Aplicar de novo");
  await aplicar.dblclick();
  // Durante o pedido: botão travado e a tela diz que está aplicando, sem o aviso vermelho.
  await expect(aplicar).toBeDisabled();
  await expect(aplicar).toHaveAttribute("aria-busy", "true");
  await expect(page.getByRole("status")).toContainText(
    "Aplicando a revisão 2 no servidor. Se ele precisar reiniciar, pode levar até 3 minutos.",
  );
  await expect(page.locator(".notice-error")).toHaveCount(0);
  await fotos(page, "60-aplicando-de-novo");
  // Um clique a mais no meio do reinício também não sai.
  await aplicar.click({ force: true });
  soltar();

  await expect(page.getByRole("status")).toHaveText(/^Revisão 2 aplicada\./);
  await expect(page.getByText(PENDENTE)).toHaveCount(0);
  await expect(page.locator(".notice-error")).toHaveCount(0);
  await expect(page.getByRole("row", { name: /Revisão 2\s*No servidor/ })).toBeVisible();
  expect(enviados).toEqual([{ revision: 2 }]);
  expect(await misturou()).toEqual([]);
  await fotos(page, "61-aplicada-sem-aviso");
});

test("aplicar de novo pela janela, depois de um 409, também não mostra o sucesso junto com o aviso", async ({
  page,
}) => {
  await pendente(page);
  const enviados: { revision?: number; version?: string }[] = [];
  await page.route("**/revisions/apply", (route) => {
    const corpo = route.request().postDataJSON() ?? {};
    enviados.push(corpo);
    if (corpo.version === "disco-2") return route.fallback();
    return route.fulfill({
      status: 409,
      json: {
        error: "previa_desatualizada",
        message: "A revisão pendente ou o efeito mudou. Veja de novo.",
        preview: {
          changes: [{ kind: "setting", key: "cpuPercent", change: "changed", from: null, to: 125 }],
          needs: "live",
          reasons: [],
          downgrade: false,
          baseRevision: 2,
          version: "disco-2",
        },
      },
    });
  });
  await listaLenta(page, () => enviados.length > 1);
  const misturou = await vigiar(page);

  await botao(page, "Aplicar de novo").click();
  const dialogo = page.getByRole("dialog", { name: "Aplicar a revisão 2?" });
  await dialogo.getByRole("button", { name: "Aplicar a revisão 2" }).click();
  await expect(dialogo).toBeHidden();
  await expect(page.getByRole("status")).toHaveText(/^Revisão 2 aplicada\./);
  await expect(page.getByText(PENDENTE)).toHaveCount(0);
  expect(enviados).toEqual([{ revision: 2 }, { revision: 2, version: "disco-2" }]);
  expect(await misturou()).toEqual([]);
});
