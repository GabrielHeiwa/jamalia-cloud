// Wings de mentira para o e2e, com as rotas e respostas do Wings 1.0.0 que a API usa: estado da
// máquina, criar, instalar (avisando o painel em /api/remote, como o Wings faz), ligar, desligar,
// reiniciar, gravar, ler e listar arquivos, sincronizar, apagar e fazer backup (com os comandos de
// salvar no console, como o Paper, e o aviso ao painel quando a cópia termina). Também faz o papel da API do Paper (versões e build), para o
// teste não depender da internet. Fica só em e2e/: não entra na imagem de produção.
// A prova com o Wings e o Paper de verdade fica nas evidências do PR.
// Uso: node e2e/wings-falso.cjs <porta>
//   POST /e2e/config   recebe o config.yml baixado no painel (endereço do painel e token da máquina)
//   GET  /e2e/pedidos  lista, em ordem, o que a API pediu (criar, gravar, ligar, desligar, apagar)
//   POST /e2e/arquivo?uuid=&file=  põe um arquivo no disco do servidor, como a instalação do Paper
//   GET  /e2e/arquivo?uuid=&file=  mostra o arquivo como ficou no disco (o painel nunca vê assim)
//   POST /e2e/lento?ms=  o reinício demora mais para ligar, como um mundo grande (0 volta ao normal)
const http = require("node:http");

const GB = 1024 ** 3;
const ESPERA_MS = 2_500;
let lento = 0;
const sistema = {
  "/api/system": { version: "1.0.0-e2e" },
  "/api/system/utilization": { memory_total: 16 * GB, disk_total: 200 * GB, disk_used: 40 * GB },
};
// Mesmo formato da Fill v3 (https://fill.papermc.io), com um link no domínio oficial. A versão mais
// nova da lista só tem build de teste (ALPHA), como no Paper: o formulário não pode mostrá-la nem
// marcá-la, senão a criação do servidor no teste do painel falha.
const hash = "0123456789abcdef".repeat(4);
const paper = {
  "/v3/projects/paper/versions": {
    versions: [
      { version: { id: "26.4.1", java: { version: { minimum: 25 } } } },
      { version: { id: "1.21.4", java: { version: { minimum: 21 } } } },
    ],
  },
  "/v3/projects/paper/versions/26.4.1/builds/latest": {
    id: 82,
    channel: "ALPHA",
    downloads: {
      "server:default": {
        url: `https://fill-data.papermc.io/v1/objects/${hash}/paper-26.4.1-82.jar`,
        checksums: { sha256: hash },
      },
    },
  },
  "/v3/projects/paper/versions/1.21.4/builds/latest": {
    id: 232,
    channel: "STABLE",
    downloads: {
      "server:default": {
        url: `https://fill-data.papermc.io/v1/objects/${hash}/paper-1.21.4-232.jar`,
        checksums: { sha256: hash },
      },
    },
  },
};

let painel = null; // { remote, tokenId, token } do config.yml
const pedidos = [];
const servidores = new Map(); // uuid -> { state, timers }
const discos = new Map(); // uuid -> Map(caminho sem a barra inicial -> texto)
const disco = (uuid) => discos.get(uuid) ?? discos.set(uuid, new Map()).get(uuid);
const consoles = new Map(); // uuid -> linhas do console do jogo
const consoleDe = (uuid) => consoles.get(uuid) ?? consoles.set(uuid, []).get(uuid);
// Respostas do Paper aos comandos que a API manda antes de copiar o mundo.
const respostas = {
  "save-off": ["Automatic saving is now disabled"],
  "save-on": ["Automatic saving is now enabled"],
  "save-all flush": ["Saving the game (this may take a moment!)", "Saved the game"],
};
const caminho = (url, nome = "file") => (url.searchParams.get(nome) ?? "").replace(/^\/+|\/+$/g, "");

const json = (res, status, body) =>
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
const ler = (req) =>
  new Promise((ok) => {
    const partes = [];
    req.on("data", (p) => partes.push(p)).on("end", () => ok(Buffer.concat(partes).toString("utf8")));
  });

/** Chamada do Wings para o painel, com "Bearer <token_id>.<token>" como o Wings real. */
async function avisar(caminho, body) {
  if (!painel) return null;
  return fetch(`${painel.remote}/api/remote/servers/${caminho}`, {
    method: body ? "POST" : "GET",
    headers: {
      authorization: `Bearer ${painel.tokenId}.${painel.token}`,
      accept: "application/json",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);
}

/** Fim da cópia de um backup, como o Wings avisa em /api/remote/backups/{id}. */
function backupPronto(id) {
  if (!painel) return;
  void fetch(`${painel.remote}/api/remote/backups/${id}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${painel.tokenId}.${painel.token}`,
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      successful: true,
      checksum: hash.slice(0, 40),
      checksum_type: "sha1",
      size: 1024,
    }),
  }).catch(() => null);
}

function mudar(uuid, state) {
  const s = servidores.get(uuid);
  if (!s) return;
  const previous_state = s.state;
  s.state = state;
  void avisar(`${uuid}/container/status`, { data: { previous_state, new_state: state } });
}

/** Passos com tempo, como o container levando alguns segundos para ligar ou desligar. */
function seguir(uuid, passos) {
  const s = servidores.get(uuid);
  for (const t of s.timers) clearTimeout(t);
  s.timers = [];
  let at = 0;
  for (const [state, espera] of passos) {
    at += espera;
    s.timers.push(setTimeout(() => mudar(uuid, state), at));
  }
}

async function instalar(uuid, ligar) {
  // O Wings real busca a configuração e o script antes de instalar.
  const config = await avisar(uuid);
  const ok = config?.status === 200 && (await config.json()).settings?.uuid === uuid;
  await avisar(`${uuid}/install`, { successful: ok, reinstall: false });
  if (ok && ligar)
    seguir(uuid, [
      ["starting", 0],
      ["running", ESPERA_MS],
    ]);
}

async function api(req, res, url) {
  const auth = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
  if (!auth) return json(res, 401, { errors: [{ code: "HttpForbidden", status: "401" }] });
  if (painel && auth !== painel.token)
    return json(res, 403, { errors: [{ code: "HttpForbidden", status: "403" }] });
  if (req.method === "GET" && sistema[url.pathname]) return json(res, 200, sistema[url.pathname]);

  if (req.method === "POST" && url.pathname === "/api/servers") {
    const { uuid, start_on_completion } = JSON.parse(await ler(req));
    pedidos.push({ acao: "criar", uuid, ligarAoInstalar: start_on_completion === true });
    servidores.set(uuid, { state: "offline", timers: [] });
    setTimeout(() => void instalar(uuid, start_on_completion === true), 3_000);
    return res.writeHead(202).end();
  }
  const m =
    /^\/api\/servers\/([0-9a-f-]{36})(\/power|\/files\/write|\/files\/contents|\/files\/list-directory|\/sync|\/commands|\/logs|\/backup)?$/.exec(
      url.pathname,
    );
  const s = m && servidores.get(m[1]);
  if (!s) return json(res, 404, { errors: [{ code: "ServerNotFound", status: "404" }] });
  const uuid = m[1];
  if (req.method === "GET" && !m[2]) return json(res, 200, { state: s.state, is_suspended: false });
  if (req.method === "POST" && m[2] === "/power") {
    const { action } = JSON.parse(await ler(req));
    pedidos.push({ acao: "energia", uuid, action });
    if (action === "start")
      seguir(uuid, [
        ["starting", 0],
        ["running", ESPERA_MS],
      ]);
    else if (action === "stop")
      seguir(uuid, [
        ["stopping", 0],
        ["offline", ESPERA_MS],
      ]);
    else if (action === "restart")
      seguir(uuid, [
        ["stopping", 0],
        ["offline", ESPERA_MS],
        ["starting", 0],
        ["running", ESPERA_MS + lento],
      ]);
    return res.writeHead(202).end();
  }
  if (req.method === "POST" && m[2] === "/files/write") {
    const texto = await ler(req);
    const arquivo = caminho(url);
    pedidos.push({ acao: "gravar", uuid, arquivo, eula: /^eula=true$/m.test(texto) });
    disco(uuid).set(arquivo, texto);
    return res.writeHead(204).end();
  }
  if (req.method === "GET" && m[2] === "/files/contents") {
    const texto = disco(uuid).get(caminho(url));
    if (texto === undefined) return json(res, 404, { errors: [{ code: "FileNotFound", status: "404" }] });
    return res.writeHead(200, { "content-type": "text/plain" }).end(texto);
  }
  if (req.method === "GET" && m[2] === "/files/list-directory") {
    const pasta = caminho(url, "directory");
    const itens = [...disco(uuid)].flatMap(([nome, texto]) => {
      const barra = nome.lastIndexOf("/");
      if (nome.slice(0, Math.max(barra, 0)) !== pasta) return [];
      const size = Buffer.byteLength(texto);
      return [{ name: nome.slice(barra + 1), size, directory: false, file: true, mime: "text/plain" }];
    });
    return json(res, 200, itens);
  }
  if (req.method === "POST" && m[2] === "/sync") {
    if (disco(uuid).get("qa-falhar") === "sim") return json(res, 503, { errors: [{ code: "offline" }] });
    pedidos.push({ acao: "sincronizar", uuid });
    return res.writeHead(204).end();
  }
  if (req.method === "POST" && m[2] === "/commands") {
    if (s.state !== "running")
      return json(res, 502, { error: "Cannot send commands to a stopped server instance." });
    const linhas = consoleDe(uuid);
    for (const comando of JSON.parse(await ler(req)).commands ?? []) {
      for (const texto of respostas[comando] ?? []) linhas.push(`[12:00:00 INFO]: ${texto}`);
      if (comando.startsWith("say ")) linhas.push(`[12:00:00 INFO]: [Server] ${comando.slice(4)}`);
    }
    return res.writeHead(204).end();
  }
  if (req.method === "GET" && m[2] === "/logs") return json(res, 200, { data: consoleDe(uuid).slice(-100) });
  if (req.method === "POST" && m[2] === "/backup") {
    const { uuid: id } = JSON.parse(await ler(req));
    setTimeout(() => backupPronto(id), 300);
    return res.writeHead(202).end();
  }
  if (req.method === "DELETE" && !m[2]) {
    for (const t of s.timers) clearTimeout(t);
    servidores.delete(uuid);
    pedidos.push({ acao: "apagar", uuid });
    return res.writeHead(204).end();
  }
  return json(res, 404, { errors: [{ code: "NotFound", status: "404" }] });
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, "http://wings");
    if (req.method === "GET" && paper[url.pathname]) return json(res, 200, paper[url.pathname]);
    if (req.method === "POST" && url.pathname === "/e2e/config") {
      const yml = await ler(req);
      const campo = (nome) => new RegExp(`^\\s*${nome}: "(.*)"$`, "m").exec(yml)?.[1] ?? "";
      painel = { remote: campo("remote"), tokenId: campo("token_id"), token: campo("token") };
      return res.writeHead(204).end();
    }
    if (req.method === "GET" && url.pathname === "/e2e/pedidos") return json(res, 200, pedidos);
    if (req.method === "POST" && url.pathname === "/e2e/lento") {
      lento = Number(url.searchParams.get("ms")) || 0;
      return res.writeHead(204).end();
    }
    if (url.pathname === "/e2e/arquivo") {
      const uuid = url.searchParams.get("uuid") ?? "";
      if (req.method === "POST") disco(uuid).set(caminho(url), await ler(req));
      return res.writeHead(200).end(disco(uuid).get(caminho(url)) ?? "");
    }
    if (url.pathname.startsWith("/api/")) return api(req, res, url);
    return json(res, 404, { errors: [{ code: "NotFound", status: "404" }] });
  })
  .listen(Number(process.argv[2]), "127.0.0.1");
