import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { capturar } from "./capturar";

// E1-06 com a API real: cadastrar, baixar o config.yml e ver a máquina respondendo (Wings de teste do
// scripts/e2e-web.sh). Roda dentro do painel.spec.ts, depois de criar o dono e antes do fluxo de servidor.
const wingsPort = Number(process.env.JAMALIA_E2E_WINGS_PORT);

async function cadastrar(page: Page, name: string, address: string, port: number) {
  await page.goto("/maquinas/nova");
  await page.getByLabel("Nome").fill(name);
  await page.getByLabel("Endereço para jogar").fill(address);
  await page.getByLabel("Endereço do Wings").fill("127.0.0.1");
  await page.getByLabel("Porta do Wings").fill(String(port));
  await page.getByLabel("Pasta dos dados").fill("/home/jamalia/wings");
  await page.getByRole("button", { name: "Cadastrar máquina" }).click();
}

async function baixar(page: Page) {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Baixar config.yml" }).click();
  expect((await download).suggestedFilename()).toBe("config.yml");
  return readFile(await (await download).path(), "utf8");
}

export async function maquinasReais(page: Page, entrar: (page: Page) => Promise<void>) {
  if (!wingsPort) throw new Error("Defina JAMALIA_E2E_WINGS_PORT (o scripts/e2e-web.sh já define).");
  await entrar(page);
  await page.goto("/maquinas");
  await expect(page.getByRole("heading", { name: "Nenhuma máquina conectada" })).toBeVisible();
  await expect(page.getByTestId("aviso-simulado")).toHaveCount(0);
  await capturar(page, "14-maquinas-vazio");

  await cadastrar(page, "Máquina principal", "203.0.113.10", wingsPort);
  await expect(page.getByRole("heading", { name: "Ligue o Wings em Máquina principal" })).toBeVisible();
  await capturar(page, "15-maquina-cadastrada");
  const config = await baixar(page);
  const token = /^token: "(.+)"$/m.exec(config)?.[1] ?? "";
  expect(token.length).toBeGreaterThan(20);
  // O token só vai para o arquivo: nada no armazenamento do navegador.
  const guardado = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  expect(guardado).not.toContain(token);
  // Como quem instala o Wings: o Wings de teste passa a usar esse config.yml para falar com a API.
  const instalado = await fetch(`http://127.0.0.1:${wingsPort}/e2e/config`, { method: "POST", body: config });
  expect(instalado.status).toBe(204);

  await page.getByRole("link", { name: "Ver a máquina" }).click();
  await expect(page.locator("h1 + .status")).toHaveText("Respondendo", { timeout: 25_000 });
  await expect(page.getByText("1.0.0-e2e")).toBeVisible();
  expect(await baixar(page)).toBe(config);
  await capturar(page, "16-maquina-detalhe");

  await cadastrar(page, "Máquina da sala", "203.0.113.24", 9);
  await expect(page.getByRole("heading", { name: /Ligue o Wings/ })).toBeVisible();
  await cadastrar(page, "Máquina da sala", "203.0.113.24", 9);
  await expect(page.locator(".notice-error")).toHaveText("Já existe uma máquina com esse nome.");
  await expect(page.getByLabel("Nome")).toHaveAttribute("aria-invalid", "true");

  await page.goto("/maquinas");
  const linhas = page.getByTestId("maquina");
  await expect(linhas.filter({ hasText: "Máquina principal" })).toContainText("Respondendo");
  await expect(linhas.filter({ hasText: "Máquina da sala" })).toContainText("Sem resposta");
  await expect(linhas.filter({ hasText: "Máquina principal" })).toContainText("16 GB");
}
