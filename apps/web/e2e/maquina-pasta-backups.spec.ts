import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { fotos } from "./servidor";

// E2-09: pasta dos backups no detalhe da máquina, com respostas falsas no formato de
// PUT /machines/{id}/backup-dir (docs/api/openapi.yaml). A rota real fica nos testes da API.
const id = "4b0f6c1e-8a51-4f0e-9a43-1f7c2d9e6a10";
const agora = "2026-12-20T12:00:00.000Z";
const config = "# config.yml falso do teste\ntoken: falso\n";

function maquinaFalsa(page: Page, inicio: { backupDir: string | null; erro?: [number, string, string] }) {
  let backupDir = inicio.backupDir;
  const pedidos: unknown[] = [];
  const maquina = () => ({
    id,
    name: "Máquina principal",
    address: "203.0.113.10",
    status: "online",
    lastSeenAt: agora,
    wingsVersion: "1.0.0",
    memoryTotalMb: 16384,
    memoryReservedMb: 4096,
    diskFreeMb: 163840,
    serverCount: 1,
    wingsHost: "127.0.0.1",
    wingsPort: 8080,
    sftpPort: 2022,
    dataDir: "/home/jamalia/wings",
    backupDir,
    createdAt: agora,
  });
  return Promise.all([
    page.route("**/api/v1/auth/me", (route) =>
      route.fulfill({ json: { user: { username: "dono", role: "owner" } } }),
    ),
    page.route(`**/api/v1/machines/${id}`, (route) => route.fulfill({ json: maquina() })),
    page.route(`**/api/v1/machines/${id}/backup-dir`, (route) => {
      const corpo = route.request().postDataJSON();
      pedidos.push({ metodo: route.request().method(), corpo });
      if (inicio.erro) {
        const [status, error, message] = inicio.erro;
        return route.fulfill({ status, json: { error, message } });
      }
      backupDir = corpo.backupDir;
      return route.fulfill({ json: { machine: maquina(), wingsConfig: config } });
    }),
  ]).then(() => pedidos);
}

async function abrir(page: Page) {
  await page.goto(`/maquinas/${id}`);
  await expect(page.getByRole("heading", { name: "Pasta dos backups" })).toBeVisible();
}

const secao = (page: Page) => page.getByRole("region", { name: "Pasta dos backups" });

test("troca a pasta dos backups e mostra os passos no Wings", async ({ page }) => {
  const pedidos = await maquinaFalsa(page, { backupDir: null });
  await abrir(page);
  await expect(secao(page)).toContainText(
    "Os backups do mundo ficam em /home/jamalia/wings/backups (o padrão, dentro da pasta do Wings).",
  );
  await expect(secao(page).getByRole("button", { name: "Voltar ao padrão" })).toHaveCount(0);

  const campo = page.getByLabel("Pasta nova");
  await campo.fill("D:\\jamalia backups");
  await page.getByRole("button", { name: "Trocar a pasta" }).click();
  await expect(secao(page).getByRole("alert")).toHaveText(
    "Use o caminho completo, começando com /, sem espaços nem acentos. Exemplo: /mnt/d/jamalia-backups.",
  );
  await expect(campo).toHaveAttribute("aria-invalid", "true");
  await campo.fill("/home/jamalia/wings/backups/");
  await page.getByRole("button", { name: "Trocar a pasta" }).click();
  await expect(secao(page).getByRole("alert")).toHaveText("Os backups já ficam nessa pasta.");
  expect(pedidos).toEqual([]);

  await campo.fill(" /mnt/d/jamalia-backups/ ");
  await page.getByRole("button", { name: "Trocar a pasta" }).click();
  await expect(secao(page).getByRole("status")).toHaveText(
    "Pasta trocada para /mnt/d/jamalia-backups. Falta o Wings passar a usar essa pasta:",
  );
  expect(pedidos).toEqual([{ metodo: "PUT", corpo: { backupDir: "/mnt/d/jamalia-backups/" } }]);
  await expect(secao(page)).toContainText("Os backups do mundo ficam em /mnt/d/jamalia-backups.");
  const passos = secao(page).getByRole("listitem");
  await expect(passos).toHaveCount(3);
  await expect(passos.nth(0)).toContainText("salve no lugar do antigo, em /home/jamalia/wings/config.yml");
  await expect(passos.nth(1)).toContainText("JAMALIA_BACKUP_DIR=/mnt/d/jamalia-backups");
  await expect(passos.nth(2).locator("code")).toHaveText([
    "docker compose -f docker-compose.wings.yml down",
    "mkdir -p /mnt/d/jamalia-backups",
    "mv /home/jamalia/wings/backups/* /mnt/d/jamalia-backups/",
    "docker compose -f docker-compose.wings.yml up -d",
  ]);

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    secao(page).getByRole("button", { name: "Baixar config.yml" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("config.yml");
  const caminho = await download.path();
  expect(await readFile(caminho, "utf8")).toBe(config);
  await fotos(page, "maquina-pasta-backups-passos");

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("button", { name: "Pronto" }).click();
  await expect(secao(page).getByRole("listitem")).toHaveCount(0);
  await expect(secao(page).getByRole("button", { name: "Voltar ao padrão" })).toBeVisible();
});

test("volta a pasta dos backups para o padrão", async ({ page }) => {
  const pedidos = await maquinaFalsa(page, { backupDir: "/mnt/d/jamalia-backups" });
  await abrir(page);
  await expect(secao(page)).toContainText("Os backups do mundo ficam em /mnt/d/jamalia-backups.");
  await fotos(page, "maquina-pasta-backups");

  await page.setViewportSize({ width: 1280, height: 800 });
  await secao(page).getByRole("button", { name: "Voltar ao padrão" }).click();
  await expect(secao(page).getByRole("status")).toHaveText(
    "Pasta trocada para o padrão. Falta o Wings voltar a usar essa pasta:",
  );
  expect(pedidos).toEqual([{ metodo: "PUT", corpo: { backupDir: null } }]);
  const passos = secao(page).getByRole("listitem");
  await expect(passos.nth(1)).toHaveText("No .env do Jamalia Cloud, apague a linha JAMALIA_BACKUP_DIR.");
  await expect(passos.nth(2).locator("code")).toContainText([
    "mkdir -p /home/jamalia/wings/backups",
    "mv /mnt/d/jamalia-backups/* /home/jamalia/wings/backups/",
  ]);
  await expect(secao(page)).toContainText("ficam em /home/jamalia/wings/backups (o padrão");
});

for (const [status, error, message] of [
  [400, "caminho_invalido", "Escolha para os backups uma pasta fora da pasta do Wings."],
  [409, "backup_em_andamento", "Espere o backup ou a restauração desta máquina terminar."],
] as const) {
  test(`mostra o erro ${error} da API e mantém o que foi digitado`, async ({ page }) => {
    const pedidos = await maquinaFalsa(page, { backupDir: null, erro: [status, error, message] });
    await abrir(page);
    const campo = page.getByLabel("Pasta nova");
    await campo.fill("/home/jamalia/wings/servidores");
    await page.getByRole("button", { name: "Trocar a pasta" }).click();
    await expect(secao(page).getByRole("alert")).toHaveText(message);
    await expect(campo).toHaveValue("/home/jamalia/wings/servidores");
    await expect(campo).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByRole("button", { name: "Trocar a pasta" })).toBeEnabled();
    await expect(secao(page).getByRole("listitem")).toHaveCount(0);
    expect(pedidos).toHaveLength(1);
    if (status === 409) await fotos(page, "maquina-pasta-backups-erro");
  });
}
