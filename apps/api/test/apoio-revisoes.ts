// Apoio dos testes de revisões: Paper e Wings de mentira, dono logado e um servidor pronto.
// ATENÇÃO: prepare() apaga o banco de DATABASE_URL; só aceita o descartável do ci-local (local, _test).
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterAll } from "vitest";
import { buildApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/sessions.js";
import { type Config, loadConfig } from "../src/config.js";
import { createDb, runMigrations } from "../src/db/client.js";
import { machines, type RevisionConfig, servers, users } from "../src/db/schema.js";
import { applyDefaults } from "../src/revisions/apply.js";
import { RevisionRepos } from "../src/revisions/git.js";
import {
  addRevision,
  latestRevision,
  type RevisionRow,
  type Secrets,
  serial,
} from "../src/revisions/store.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Defina DATABASE_URL (use scripts/ci-local.sh)");
const disposable = /^postgres(ql)?:\/\/[^@/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w+_test$/;
if (!disposable.test(databaseUrl)) throw new Error("Estes testes apagam o banco: use o do ci-local");
export const { db, pool } = createDb(databaseUrl);

/** Build estável mais novo de cada versão no Paper de mentira; o jar vem no formato do oficial. */
export const PAPER: Record<string, { java: number; build: number }> = {
  "26.1": { java: 25, build: 40 },
  "1.21.4": { java: 21, build: 232 },
  "1.20.6": { java: 21, build: 151 },
};
export const jarOf = (version: string, build: number) => ({
  url: `https://fill-data.papermc.io/v1/objects/${String(build).padStart(64, "a")}/paper-${version}-${build}.jar`,
  sha256: String(build).padStart(64, "0"),
});
const paper = createServer((request, response) => {
  const latest = /^\/v3\/projects\/paper\/versions\/([^/]+)\/builds\/latest$/.exec(request.url ?? "")?.[1];
  const found = latest ? PAPER[latest] : undefined;
  const body =
    request.url === "/v3/projects/paper/versions"
      ? {
          versions: Object.entries(PAPER).map(([id, { java }]) => ({
            version: { id, java: { version: { minimum: java } } },
          })),
        }
      : latest && found
        ? (({ url, sha256 }) => ({
            id: found.build,
            channel: "STABLE",
            downloads: { "server:default": { url, checksums: { sha256 } } },
          }))(jarOf(latest, found.build))
        : undefined;
  response
    .writeHead(body ? 200 : 404, { "content-type": "application/json" })
    .end(JSON.stringify(body ?? {}));
});
const temps: string[] = [];
afterAll(() => Promise.all(temps.map((dir) => rm(dir, { recursive: true, force: true }))));
async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), "revisoes-"));
  temps.push(dir);
  return dir;
}

/** Estado do Wings de mentira: a pasta do servidor na memória, o estado e cada pedido. */
export const wings = {
  disk: new Map<string, string>(),
  state: "offline",
  calls: [] as string[],
  down: false,
  /** O servidor fica em "stopping" ao pedir para desligar (para testar o prazo). */
  stuck: false,
  /** Caminhos (sem /api/servers/{id}) que respondem 503. */
  failing: new Set<string>(),
  /** Como o Wings real: instalando, aceita o pedido de ligar mas não liga. */
  installing: false,
  /** Quando o processo ligou; o GET devolve o tempo ligado, como o Wings real. */
  startedAt: 0,
  /** Console do jogo: os comandos de salvar respondem como o Paper. */
  logs: [] as string[],
  /** O jogo não responde ao `save-all flush` (para testar o prazo do backup). */
  saveSilent: false,
  /** Backups guardados: uma cópia da pasta do servidor por backup. */
  backups: new Map<string, Map<string, string>>(),
  /** Como o Wings real: avisa o painel sozinho quando a cópia termina (desligue para avisar à mão). */
  autoFinish: true,
  /** Com `autoFinish`, o aviso diz que a cópia falhou. */
  copyFails: false,
};
/** Aviso de fim de cópia ao painel, pelo harness do teste em andamento. */
let finished: (uuid: string) => Promise<unknown> = async () => undefined;
// Prazos curtos: um reinício que não termina falha em meio segundo, não em três minutos.
Object.assign(applyDefaults, { pollMs: 5, stopTimeoutMs: 500, restartTimeoutMs: 500 });

let token = "";
const wingsServer = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => {
    body += chunk;
  });
  request.on("end", () => {
    if (wings.down) return response.writeHead(503).end();
    if (request.headers.authorization !== `Bearer ${token}`) return response.writeHead(403).end();
    const url = new URL(request.url ?? "", "http://wings");
    const path = url.pathname.replace(/^\/api\/servers\/[0-9a-f-]+/, "");
    const file = (url.searchParams.get("file") ?? "").replace(/^\/+/, "");
    wings.calls.push(`${request.method} ${path}${file ? ` ${file}` : ""}${body && !file ? ` ${body}` : ""}`);
    const json = (status: number, data: unknown = {}) =>
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
    if (path === "/files/contents") {
      const text = wings.disk.get(file);
      return text === undefined ? json(404) : response.writeHead(200).end(text);
    }
    if (path === "/files/list-directory") {
      const dir = (url.searchParams.get("directory") ?? "").replace(/^\/+|\/+$/g, "");
      const inDir = [...wings.disk].filter(
        ([name]) => name.slice(0, name.lastIndexOf("/") + 1) === (dir && `${dir}/`),
      );
      return json(
        200,
        inDir.map(([name, text]) => ({
          name: name.split("/").pop(),
          size: text.length,
          directory: false,
          mime: "text/plain",
        })),
      );
    }
    if (path === "/files/write") {
      wings.disk.set(file, body);
      return response.writeHead(204).end();
    }
    if (wings.failing.has(path)) return response.writeHead(503).end();
    if (path === "" && request.method === "GET") {
      const uptime = wings.state === "running" ? Date.now() - wings.startedAt : 0;
      return json(200, { state: wings.state, utilization: { uptime } });
    }
    if (path === "/logs") return json(200, { data: wings.logs.slice(-100) });
    if (path === "/commands") {
      if (wings.state !== "running")
        return json(502, { error: "Cannot send commands to a stopped server instance." });
      for (const command of (JSON.parse(body) as { commands: string[] }).commands) {
        if (command === "save-off") wings.logs.push("[12:00:00 INFO]: Automatic saving is now disabled");
        if (command === "save-on") wings.logs.push("[12:00:01 INFO]: Automatic saving is now enabled");
        if (command === "save-all flush") {
          wings.logs.push("[12:00:00 INFO]: Saving the game (this may take a moment!)");
          if (!wings.saveSilent) wings.logs.push("[12:00:00 INFO]: Saved the game");
        }
        if (command.startsWith("say ")) wings.logs.push(`[12:00:00 INFO]: [Server] ${command.slice(4)}`);
      }
      return response.writeHead(204).end();
    }
    if (path === "/backup") {
      const { uuid } = JSON.parse(body) as { uuid: string };
      wings.backups.set(uuid, new Map(wings.disk));
      json(202);
      if (wings.autoFinish) setImmediate(() => void finished(uuid));
      return;
    }
    const backup = /^\/backup\/([0-9a-f-]+)(\/restore)?$/.exec(path);
    if (backup) {
      const copy = wings.backups.get(backup[1] ?? "");
      if (!copy) return json(404, { error: "The requested backup was not found on this node." });
      if (request.method === "DELETE") {
        wings.backups.delete(backup[1] ?? "");
        return response.writeHead(204).end();
      }
      // Como o Wings real: desliga, apaga a pasta e põe a do backup no lugar.
      wings.state = "offline";
      wings.disk = new Map(copy);
      return json(202);
    }
    if (path === "/reinstall") wings.installing = true;
    if (path === "/power" && !wings.installing) {
      const { action } = JSON.parse(body) as { action: string };
      wings.state = action !== "stop" ? "running" : wings.stuck ? "stopping" : "offline";
      if (action !== "stop") wings.startedAt = Date.now();
    }
    json(204);
  });
});

const listen = (server: Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );
let paperPort = 0;
export async function start() {
  await runMigrations(db);
  await listen(wingsServer);
  paperPort = await listen(paper);
}

export async function stop() {
  await new Promise((resolve) => wingsServer.close(resolve));
  await new Promise((resolve) => paper.close(resolve));
  await pool.end();
}

export interface Harness {
  app: FastifyInstance;
  config: Config;
  cookies: Record<string, string>;
  serverId: string;
  /** O servidor e a máquina como estão no banco agora. */
  rows: () => Promise<{ server: typeof servers.$inferSelect; machine: typeof machines.$inferSelect }>;
  /** Pedido do dono logado a `/api/v1/servers/{id}` + `path`. */
  api: (
    method: "GET" | "PUT" | "POST" | "DELETE",
    path: string,
    payload?: object,
  ) => Promise<LightMyRequestResponse>;
  /** Pedido do Wings ao painel em `/api/remote` + `path`, com o token da máquina. */
  remote: (method: "GET" | "POST", path: string, payload?: object) => Promise<LightMyRequestResponse>;
}

/** Banco limpo, dono logado, uma máquina e um servidor 1.21.4 instalado e desligado. */
export async function prepare(serverProperties?: string): Promise<Harness> {
  await db.execute(sql`truncate table ${users}, ${machines} cascade`);
  wings.disk = new Map(serverProperties === undefined ? [] : [["server.properties", serverProperties]]);
  wings.state = "offline";
  wings.calls = [];
  wings.down = false;
  wings.stuck = false;
  wings.failing = new Set();
  wings.installing = false;
  wings.startedAt = 0;
  wings.logs = [];
  wings.saveSilent = false;
  wings.backups = new Map();
  wings.autoFinish = true;
  wings.copyFails = false;
  const setupToken = randomBytes(24).toString("hex");
  const config = loadConfig({
    DATABASE_URL: databaseUrl,
    SETUP_TOKEN: setupToken,
    LOG_LEVEL: "silent",
    SECRET_KEY: randomBytes(32).toString("hex"),
    PAPER_API_URL: `http://127.0.0.1:${paperPort}`,
    REVISIONS_DIR: await tempDir(),
  });
  const app = await buildApp({ config, db });
  const setup = await app.inject({
    method: "POST",
    url: "/api/v1/auth/setup",
    payload: { setupToken, username: "dono", password: randomBytes(24).toString("hex") },
  });
  const cookies = { [SESSION_COOKIE]: setup.cookies.find((c) => c.name === SESSION_COOKIE)?.value ?? "" };
  const registered = await app.inject({
    method: "POST",
    url: "/api/v1/machines",
    cookies,
    payload: {
      name: "Máquina principal",
      address: "203.0.113.10",
      wingsHost: "127.0.0.1",
      wingsPort: (wingsServer.address() as AddressInfo).port,
      sftpPort: 2022,
      dataDir: "/srv/wings",
    },
  });
  const { machine, wingsConfig } = registered.json();
  token = JSON.parse(/^token: (".*")$/m.exec(wingsConfig)?.[1] ?? '""');
  const tokenId = JSON.parse(/^token_id: (".*")$/m.exec(wingsConfig)?.[1] ?? '""');
  const [row] = await db
    .insert(servers)
    .values({
      machineId: machine.id,
      name: "Sobrevivência",
      minecraftVersion: "1.21.4",
      paperBuild: 232,
      jarUrl: "https://fill-data.papermc.io/v1/objects/x/paper-1.21.4-232.jar",
      jarSha256: "2".repeat(64),
      image: "ghcr.io/pelican-eggs/yolks:java_21",
      memoryMb: 2048,
      port: 25601,
      state: "offline",
      eulaAcceptedAt: new Date(),
    })
    .returning();
  const serverId = row?.id ?? "";
  const rows = async () => {
    const [found] = await db
      .select({ server: servers, machine: machines })
      .from(servers)
      .innerJoin(machines, eq(servers.machineId, machines.id))
      .where(eq(servers.id, serverId));
    if (!found) throw new Error("servidor de teste sumiu");
    return found;
  };
  const api: Harness["api"] = (method, path, payload) =>
    app.inject({
      method,
      url: `/api/v1/servers/${serverId}${path}`,
      cookies,
      ...(payload ? { payload } : {}),
    });
  const remote: Harness["remote"] = (method, path, payload) =>
    app.inject({
      method,
      url: `/api/remote${path}`,
      headers: { authorization: `Bearer ${tokenId}.${token}` },
      ...(payload ? { payload } : {}),
    });
  finished = (uuid) =>
    remote("POST", `/backups/${uuid}`, {
      successful: !wings.copyFails,
      checksum: createHash("sha1").update(uuid).digest("hex"),
      checksum_type: "sha1",
      size: 1024,
    });
  return { app, config, cookies, serverId, rows, api, remote };
}

/** Grava a revisão seguinte só no histórico, sem mexer no servidor (como uma publicação que falhou). */
export async function nextRevision(h: Harness, change: Partial<RevisionConfig>, secrets: Secrets = {}) {
  const repos = new RevisionRepos(h.config.revisionsDir);
  const key = h.config.secretKey ?? Buffer.alloc(0);
  const meta = { authorId: null, authorName: "dono", note: null, restoredFrom: null, message: "teste" };
  return serial(h.serverId, async () => {
    const last = (await latestRevision(db, h.serverId)) as RevisionRow;
    return addRevision(db, repos, key, h.serverId, {
      ...meta,
      config: { ...last.config, ...change },
      secrets,
    });
  });
}

/** A revisão 1, lida da máquina pela API, e a seguinte com `change`; zera os pedidos ao Wings. */
export async function firstAndNext(h: Harness, change: Partial<RevisionConfig>, secrets?: Secrets) {
  await h.api("GET", "/revisions");
  const first = (await latestRevision(db, h.serverId)) as RevisionRow;
  const second = await nextRevision(h, change, secrets);
  wings.calls = [];
  return { first, second };
}
