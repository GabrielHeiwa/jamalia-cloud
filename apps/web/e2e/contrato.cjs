// Contrato da tela com a API: o painel de verdade (build standalone, com CSP e proxy) falando com uma
// API de teste no formato das rotas da API (console WebSocket, arquivos e jogadores permitidos).
// Rodar em apps/web depois do "pnpm build"; o scripts/ci-local.sh já roda.
const { chromium, expect } = require("@playwright/test");
const { WebSocketServer } = require("next/dist/compiled/ws");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const http = require("node:http");
const assert = require("node:assert/strict");
const id = "3b051950-3272-4037-85e8-f91d18913a20";
const base = `/api/v1/servers/${id}`;
const host = "127.0.0.1";
const cookie = crypto.randomUUID();
const player = { name: "Lua_07", uuid: crypto.randomUUID() };
let players = [];
const item = { name: "a & b.txt", path: "a & b.txt", type: "file", size: 8, editable: true };
let text = "original";
const server = {
  id,
  name: "Vale do Cedro",
  machineId: crypto.randomUUID(),
  game: "minecraft-java",
  flavor: "paper",
  minecraftVersion: "1.21.4",
  memoryMb: 4096,
  port: 25565,
  joinAddress: "203.0.113.10:25565",
  state: "running",
  eulaAcceptedAt: new Date().toISOString(),
  createdAt: new Date().toISOString(),
};
const api = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const path = url.pathname;
  const json = (value) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(value));
  };
  if (path.endsWith("/auth/me")) return json({ user: { username: "dono", role: "owner" } });
  // Mesmo formato de GET /api/v1/servers/{id} da API (apps/api/src/routes/servers.ts).
  if (path === base) return json(server);
  if (path === `${base}/allowlist`) return json({ enabled: true, players });
  if (path === `${base}/allowlist/players` && req.method === "POST") {
    const data = await new Response(req).json();
    assert.deepEqual(data, { name: player.name });
    players = [player];
    res.statusCode = 201;
    return json(player);
  }
  if (path === `${base}/allowlist/players/${player.uuid}` && req.method === "DELETE") {
    players = [];
    return res.writeHead(204).end();
  }
  const file = url.searchParams.get("path");
  if (path === `${base}/files` && file === "/") return json({ path: file, entries: [item] });
  if (path === `${base}/files/content` && file === item.path) {
    if (req.method === "PUT") {
      assert.match(req.headers["content-type"], /^text\/plain/);
      text = await new Response(req).text();
      return res.writeHead(204).end();
    }
    return res.writeHead(200, { "Content-Type": "text/plain" }).end(text);
  }
  if (path === `${base}/files/download` && file === item.path)
    return res.writeHead(200, { "Content-Type": "application/octet-stream" }).end(text);
  if (path === `${base}/files/upload` && file === "/") {
    const form = await new Response(req, { headers: req.headers }).formData();
    assert.equal(await form.get("files").text(), "teste");
    res.statusCode = 201;
    return json({
      entries: [{ name: "teste.txt", path: "teste.txt", type: "file", size: 5, editable: true }],
    });
  }
  res.writeHead(404).end();
});
(async () => {
  api.listen(0, host);
  await once(api, "listening");
  const temp = http.createServer().listen(0, host);
  await once(temp, "listening");
  const port = temp.address().port;
  temp.close();
  await once(temp, "close");
  const origin = `http://${host}:${port}`;
  const wss = new WebSocketServer({ server: api });
  let count = 0;
  wss.on("connection", (socket, req) => {
    assert.equal(req.url, `${base}/console`);
    assert.equal(req.headers.origin, origin);
    assert.ok(req.headers.cookie?.includes(`jamalia_session=${cookie}`));
    console.log("Upgrade OK, caminho, Origin e cookie de teste preservados");
    if (++count === 1) return socket.close(4502);
    const send = (data) => socket.send(JSON.stringify(data));
    send({ type: "state", state: "running" });
    send({ type: "stats", memoryMb: 200, cpuPercent: 3, players: 1 });
    send({ type: "log", at: new Date().toISOString(), line: "Conexão confirmada" });
    socket.on("message", (buf) => {
      assert.deepEqual(JSON.parse(buf.toString()), { type: "command", command: "list" });
      send({ type: "log", at: new Date().toISOString(), line: "Comando confirmado" });
    });
  });
  require("node:fs").cpSync(".next/static", ".next/standalone/apps/web/.next/static", { recursive: true });
  const web = spawn(process.execPath, [".next/standalone/apps/web/server.js"], {
    stdio: "inherit",
    env: {
      ...process.env,
      HOSTNAME: host,
      PORT: String(port),
      JAMALIA_API_URL: `http://${host}:${api.address().port}`,
    },
  });
  process.once("exit", () => web.kill());
  let browser;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page
      .context()
      .addCookies([
        { name: "jamalia_session", value: cookie, url: origin, httpOnly: true, sameSite: "Strict" },
      ]);
    await expect
      .poll(async () =>
        fetch(`${origin}/entrar`)
          .then((r) => r.status)
          .catch(() => 0),
      )
      .toBe(200);
    await page.goto(`${origin}/servidores/${id}/console`);
    await expect(page.getByText(/Máquina sem resposta/)).toBeVisible();
    await expect(page.getByRole("log")).toContainText("Conexão confirmada");
    await page.getByLabel("Comando", { exact: true }).fill("list");
    await page.getByRole("button", { name: "Enviar" }).click();
    await expect(page.getByRole("log")).toContainText("Comando confirmado");
    assert.equal(count, 2);
    console.log("OK WebSocket no standalone com CSP, 4502, reconexão, comando e resposta");
    const button = (name) => page.getByRole("button", { name, exact: true });
    await page.getByRole("link", { name: "Arquivos" }).click();
    await button(item.name).click();
    await page.getByLabel("Conteúdo").fill("edição");
    await button("Salvar").click();
    await expect(page.getByText("Arquivo salvo.")).toBeVisible();
    assert.equal(text, "edição");
    const download = page.waitForEvent("download");
    await button("Baixar").click();
    assert.equal(await require("node:fs/promises").readFile(await (await download).path(), "utf8"), text);
    await button("Voltar").click();
    await page
      .locator("input[type=file]")
      .setInputFiles({ name: "teste.txt", mimeType: "text/plain", buffer: Buffer.from("teste") });
    await expect(page.getByText("Envio concluído.")).toBeVisible();
    console.log("OK pastas, nome com espaços e &, GET/PUT texto, download e multipart");
    await page.getByRole("link", { name: "Jogadores" }).click();
    await page.getByLabel("Nome no Minecraft").fill(player.name);
    await button("Adicionar").click();
    await button(`Remover ${player.name}`).click();
    await button("Confirmar remoção").click();
    await expect(page.getByText("Nenhum jogador na lista.")).toBeVisible();
    assert.equal(players.length, 0);
    console.log("OK GET da lista, POST do nome e DELETE com UUID");
  } finally {
    await browser?.close();
    web.kill();
    wss.close();
    api.close();
    api.closeAllConnections();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
