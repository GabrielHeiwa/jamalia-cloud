import { expect, type Page } from "@playwright/test";
export const id = "3b051950-3272-4037-85e8-f91d18913a20";
export async function abrir(page: Page) {
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({ json: { user: { username: "dono", role: "owner" } } }),
  );
  await page.addInitScript((serverId) => {
    const key = "jamalia:simulado:v1";
    if (!localStorage.getItem(key))
      localStorage.setItem(
        key,
        JSON.stringify([
          {
            id: serverId,
            name: "Vale do Cedro",
            port: 25565,
            memoryMb: 4096,
            minecraftVersion: "1.21.4",
            machineId: "4b0f6c1e-8a51-4f0e-9a43-1f7c2d9e6a10",
            steps: [{ at: 0, state: "running" }],
          },
        ]),
      );
  }, id);
  await page.goto(`/servidores/${id}`);
  await expect(page.getByTestId("aviso-simulado")).toBeVisible();
}
export async function fotos(page: Page, nome: string) {
  for (const [tipo, width, height] of [
    ["computador", 1280, 800],
    ["celular", 390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width);
    await page.screenshot({
      path: `test-results/capturas/${nome}-${tipo}.png`,
      fullPage: true,
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}
