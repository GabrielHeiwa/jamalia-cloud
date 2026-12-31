import { expect, type Page, test } from "@playwright/test";
import { revisoesFalsas } from "./revisoes";
import { abrir } from "./servidor";

// Regressões da rodada 6. Aqui a tela usa o apoio normal do projeto.
// A reprodução com API e PostgreSQL fica no roteiro independente qa6-telas.spec.ts.
const aplicar = (page: Page) => page.getByRole("button", { name: "Aplicar de novo", exact: true });
const sucesso = (page: Page) => page.locator("section.panel > p.notice-info");
const pendencia = "A revisão 2 foi publicada, mas ainda não chegou ao servidor.";

async function preparar(page: Page) {
  await abrir(page);
  const revisoes = await revisoesFalsas(page, { maquinaFora: true });
  revisoes.publicarPorFora({ cpuPercent: 125 });
  await page.getByRole("link", { name: "Revisões", exact: true }).click();
  await expect(page.getByText(pendencia)).toBeVisible();
  return revisoes;
}

// Pausa a lista depois do sucesso. Nenhum tempo de resposta específico é exigido.
async function segurarLista(page: Page) {
  let chegou = false;
  let soltar = () => {};
  const espera = new Promise<void>((resolve) => {
    soltar = resolve;
  });
  await page.route(/\/revisions$/, async (route) => {
    chegou = true;
    await espera;
    return route.fallback();
  });
  return async () => {
    try {
      await expect.poll(() => chegou).toBe(true);
      // Se a confirmação ainda está aberta, o botão externo também está inacessível.
      if (!(await page.getByRole("dialog").isVisible()) && (await aplicar(page).isVisible())) {
        expect
          .soft(await aplicar(page).isEnabled(), "O aviso antigo não pode disparar outra aplicação")
          .toBe(false);
      }
    } finally {
      soltar();
    }
  };
}

test("QA6 X1 • a confirmação após 409 protege o aviso até a lista nova", async ({ page }) => {
  await preparar(page);
  let pedidos = 0;
  await page.route("**/revisions/apply", (route) => {
    if (++pedidos > 1) return route.fallback();
    return route.fulfill({
      status: 409,
      json: {
        error: "previa_desatualizada",
        message: "Confira a prévia.",
        preview: {
          changes: [{ kind: "setting", key: "cpuPercent", change: "changed", from: null, to: 125 }],
          needs: "live",
          reasons: [],
          downgrade: false,
          baseRevision: 2,
          version: "nova",
        },
      },
    });
  });
  await aplicar(page).click();
  const dialogo = page.getByRole("dialog");
  await expect(dialogo).toBeVisible();
  await expect(page.getByText(pendencia)).toBeVisible();
  const conferir = await segurarLista(page);
  await dialogo.getByRole("button", { name: "Aplicar a revisão 2" }).click();
  await conferir();
  await expect(sucesso(page)).toContainText("Revisão 2 aplicada");
  expect(pedidos).toBe(2);
  await expect(aplicar(page)).toHaveCount(0);
});

test("QA6 X2 • uma falha na leitura não deixa uma revisão aplicada como pendente", async ({ page }) => {
  await preparar(page);
  let falhas = 0;
  let pedidos = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/revisions/apply")) pedidos++;
  });
  await page.route(/\/revisions$/, (route) => {
    if (falhas) return route.fallback();
    falhas++;
    return route.abort("failed");
  });
  await page.evaluate(() => {
    const estado = window as unknown as { contradicao: boolean };
    estado.contradicao = false;
    new MutationObserver(() => {
      const ok = document.querySelector("section.panel > p.notice-info")?.textContent;
      const alerta = document.querySelector("section.panel .notice-error");
      if (ok?.includes("Revisão 2 aplicada") && alerta) estado.contradicao = true;
    }).observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
  });
  const ok = page.waitForResponse((r) => r.url().endsWith("/revisions/apply") && r.status() === 200);
  await aplicar(page).click();
  await ok;
  await expect.poll(() => falhas).toBe(1);
  // Aceita atualizar automaticamente ou oferecer uma nova leitura da lista.
  const linha = (n: number) =>
    page.getByRole("row").filter({ has: page.getByText(`Revisão ${n}`, { exact: true }) });
  const atualizar = page.getByRole("button", { name: /tentar de novo|recarregar|atualizar/i });
  await expect.soft
    .poll(
      async () =>
        (await atualizar.count()) > 0 || (await linha(2).filter({ hasText: "No servidor" }).count()) > 0,
      { message: "Faltou atualizar a lista ou oferecer nova leitura, sem repetir a aplicação" },
    )
    .toBe(true);
  const contradicao = () => page.evaluate(() => (window as unknown as { contradicao: boolean }).contradicao);
  expect(await contradicao(), "Sucesso junto com aviso vermelho").toBe(false);
  await expect(page.getByText(pendencia)).toHaveCount(0);
  await expect(linha(1).filter({ hasText: "No servidor" })).toHaveCount(0);
  await expect(aplicar(page)).toHaveCount(0);
  if (await atualizar.count()) await atualizar.first().click();
  await expect(linha(2)).toContainText("No servidor");
  expect(await contradicao()).toBe(false);
  expect(pedidos).toBe(1);
});

test("QA6 X3 • depois de 502, destrava e permite uma nova tentativa", async ({ page }) => {
  await preparar(page);
  let pedidos = 0;
  await page.route("**/revisions/apply", (route) => {
    if (++pedidos > 1) return route.fallback();
    return route.fulfill({
      status: 502,
      json: { error: "revisao_nao_aplicada", message: "Criada, mas não aplicada." },
    });
  });
  await aplicar(page).dblclick();
  await expect(page.getByText("Criada, mas não aplicada.")).toBeVisible();
  await expect(sucesso(page)).toHaveCount(0);
  await expect(aplicar(page)).toBeEnabled();
  expect(pedidos).toBe(1);
  await aplicar(page).click();
  await expect(sucesso(page)).toContainText("Revisão 2 aplicada");
  await expect(page.locator(".notice-error")).toHaveCount(0);
  expect(pedidos).toBe(2);
});

test("QA6 X6 • Voltar protege o aviso anterior até a lista nova", async ({ page }) => {
  const revisoes = await preparar(page);
  await page
    .getByRole("row")
    .filter({ has: page.getByText("Revisão 1", { exact: true }) })
    .getByRole("button", { name: "Ver" })
    .click();
  await page.getByRole("button", { name: "Voltar para esta" }).click();
  const confirmar = page.getByRole("dialog").getByRole("button", { name: "Voltar para a revisão 1" });
  await expect(confirmar).toBeVisible();
  // Simula a resposta de restauração bem-sucedida enquanto a faixa da 2 ainda está na página.
  await page.route("**/revisions/1/restore", (route) => {
    revisoes.aplicarPorFora();
    revisoes.publicarPorFora({ cpuPercent: null });
    return route.fulfill({
      status: 201,
      json: {
        revision: {
          number: 3,
          createdAt: new Date().toISOString(),
          author: "dono",
          note: null,
          restoredFrom: 1,
          commit: "c3",
        },
        applied: "live",
      },
    });
  });
  const conferir = await segurarLista(page);
  await confirmar.click();
  await conferir();
  await expect(sucesso(page)).toContainText("a revisão 3 usa as configurações da revisão 1");
  await expect(aplicar(page)).toHaveCount(0);
});
