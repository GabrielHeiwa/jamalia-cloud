import path from "node:path";
import { devices, type Page } from "@playwright/test";

const pasta = process.env.JAMALIA_E2E_CAPTURAS ?? "test-results/capturas";

/** Salva a tela atual no computador e também como ela fica num celular (mesma sessão e mesmos dados). */
export async function capturar(page: Page, nome: string, { celular = true, inteira = true } = {}) {
  // animations: "disabled" termina as animações antes da foto (ex.: a janela de confirmação abrindo).
  await page.screenshot({
    path: path.join(pasta, `${nome}-computador.png`),
    fullPage: inteira,
    animations: "disabled",
  });
  if (!celular) return;
  const browser = page.context().browser();
  if (!browser) return;
  const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
  const context = await browser.newContext({ ...pixel, storageState: await page.context().storageState() });
  const mobile = await context.newPage();
  await mobile.goto(page.url());
  await mobile.waitForLoadState("networkidle");
  await mobile.screenshot({
    path: path.join(pasta, `${nome}-celular.png`),
    fullPage: true,
    animations: "disabled",
  });
  await context.close();
}
