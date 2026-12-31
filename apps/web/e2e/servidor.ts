import { createHash } from "node:crypto";
import { expect, type Page } from "@playwright/test";

// Console, arquivos e jogadores testam a tela com respostas falsas no formato da API (docs/api e
// apps/api/src/routes). A ligação real dessas rotas fica no e2e/contrato.cjs e na prova com o Wings real.
export const id = "3b051950-3272-4037-85e8-f91d18913a20";
const machineId = "4b0f6c1e-8a51-4f0e-9a43-1f7c2d9e6a10";
const agora = "2026-12-20T12:00:00.000Z";
export const servidor = {
  id,
  name: "Vale do Cedro",
  machineId,
  game: "minecraft-java",
  flavor: "paper",
  minecraftVersion: "1.21.4",
  memoryMb: 4096,
  port: 25565,
  joinAddress: "203.0.113.10:25565",
  state: "running",
  eulaAcceptedAt: agora,
  createdAt: agora,
};
const maquina = {
  id: machineId,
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
};
const erro = (status: number, error: string, message: string) => ({ status, json: { error, message } });

/** Texto UTF-8 sem NUL, como a API decide se o editor abre o arquivo. */
function texto(data: Buffer) {
  try {
    const t = new TextDecoder("utf-8", { fatal: true }).decode(data);
    return t.includes("\0") ? null : t;
  } catch {
    return null;
  }
}

function arquivos(page: Page) {
  const pastas = new Set(["config", "logs", "plugins"]);
  const dados = new Map<string, Buffer>([
    ["eula.txt", Buffer.from("eula=true\n")],
    ["server.properties", Buffer.from("motd=Vale do Cedro\nmax-players=20\nwhite-list=true\n")],
    ["logs/latest.log", Buffer.from('[12:00:00 INFO]: Done (3.2s)! For help, type "help"\n')],
  ]);
  const entrada = (path: string, data?: Buffer) => ({
    name: path.split("/").pop() ?? path,
    path,
    type: data ? "file" : "directory",
    size: data?.length ?? 0,
    modifiedAt: agora,
    editable: !!data && data.length <= 2 * 1024 * 1024 && texto(data) !== null,
  });
  return page.route(new RegExp(`/api/v1/servers/${id}/files(/[a-z]+)?\\?`), async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = (url.searchParams.get("path") ?? "/").split("/").filter(Boolean).join("/");
    const rota = url.pathname.split("/files")[1];
    const dentro = (p: string) => p.slice(0, p.lastIndexOf("/") + 1) === (path ? `${path}/` : "");
    if (rota === "" && req.method() === "GET") {
      const entries = [
        ...[...pastas].filter(dentro).map((p) => entrada(p)),
        ...[...dados].filter(([p]) => dentro(p)).map(([p, d]) => entrada(p, d)),
      ].sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1));
      return route.fulfill({ json: { path: path || "/", entries } });
    }
    if (rota === "/upload" && req.method() === "POST") {
      const type = req.headers()["content-type"] ?? "";
      const corpo = new Uint8Array(req.postDataBuffer() ?? Buffer.alloc(0));
      const form = await new Response(corpo, { headers: { "content-type": type } }).formData();
      const entries = [];
      for (const file of form.getAll("files") as File[]) {
        const p = path ? `${path}/${file.name}` : file.name;
        dados.set(p, Buffer.from(await file.arrayBuffer()));
        const { modifiedAt: _, ...sem } = entrada(p, dados.get(p));
        entries.push(sem);
      }
      return route.fulfill({ status: 201, json: { entries } });
    }
    const data = dados.get(path);
    if (rota === "/content" && req.method() === "PUT") {
      dados.set(path, req.postDataBuffer() ?? Buffer.alloc(0));
      return route.fulfill({ status: 204 });
    }
    if (!data) return route.fulfill(erro(404, "nao_encontrado", "Arquivo não encontrado."));
    if (rota === "/content") {
      const t = texto(data);
      if (t === null)
        return route.fulfill(erro(415, "arquivo_binario", "Este arquivo não é texto. Use Baixar."));
      return route.fulfill({ body: t, contentType: "text/plain; charset=utf-8" });
    }
    const name = path.split("/").pop() ?? "arquivo";
    return route.fulfill({
      body: data,
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      },
    });
  });
}

function jogadores(page: Page) {
  const players: { uuid: string; name: string }[] = [];
  // UUID fixo por nome, no formato com hífens que a API devolve (o real vem da Mojang).
  const uuidDe = (name: string) =>
    createHash("md5")
      .update(name.toLowerCase())
      .digest("hex")
      .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  return page.route(new RegExp(`/api/v1/servers/${id}/allowlist`), async (route) => {
    const req = route.request();
    const remover = /\/players\/([0-9a-f-]+)$/.exec(new URL(req.url()).pathname)?.[1];
    if (req.method() === "GET") return route.fulfill({ json: { enabled: true, players } });
    if (req.method() === "POST") {
      const { name } = req.postDataJSON() as { name: string };
      const found = { uuid: uuidDe(name), name };
      if (!players.some((p) => p.uuid === found.uuid)) players.push(found);
      return route.fulfill({ status: 201, json: found });
    }
    const i = players.findIndex((p) => p.uuid === remover);
    if (req.method() !== "DELETE" || i < 0)
      return route.fulfill(erro(404, "nao_encontrado", "Esse jogador não está na lista."));
    players.splice(i, 1);
    return route.fulfill({ status: 204 });
  });
}

function console_(page: Page) {
  const log = (line: string) => JSON.stringify({ type: "log", line, at: new Date().toISOString() });
  return page.routeWebSocket(new RegExp(`/api/v1/servers/${id}/console$`), (ws) => {
    ws.send(JSON.stringify({ type: "state", state: "running" }));
    ws.send(JSON.stringify({ type: "stats", cpuPercent: 12.5, memoryMb: 1830, players: 0 }));
    ws.send(log("[12:00:00 INFO]: Mundo carregado"));
    ws.onMessage((message) => {
      const frame = JSON.parse(String(message)) as { type: string; command: string };
      if (frame.type !== "command") return;
      if (frame.command === "list") ws.send(log("[12:00:05 INFO]: Nenhum jogador conectado"));
      setTimeout(() => ws.send(log("[12:00:09 INFO]: Progresso do mundo salvo")), 4_000);
    });
  });
}

export async function abrir(page: Page) {
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({ json: { user: { username: "dono", role: "owner" } } }),
  );
  await page.route(`**/api/v1/servers/${id}`, (route) => route.fulfill({ json: servidor }));
  await page.route("**/api/v1/machines", (route) => route.fulfill({ json: { machines: [maquina] } }));
  await Promise.all([arquivos(page), jogadores(page), console_(page)]);
  await page.goto(`/servidores/${id}`);
  await expect(page.getByRole("heading", { name: "Vale do Cedro" })).toBeVisible();
  await expect(page.getByTestId("aviso-simulado")).toHaveCount(0);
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
