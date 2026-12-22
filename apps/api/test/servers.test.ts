import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/sessions.js";
import { type Config, loadConfig } from "../src/config.js";
import { createDb, runMigrations } from "../src/db/client.js";
import { machines, servers, users } from "../src/db/schema.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Defina DATABASE_URL (use scripts/ci-local.sh)");

const setupToken = randomBytes(24).toString("hex");
const { db, pool } = createDb(databaseUrl);
const sha = "ab".repeat(32);
const jarUrl = `https://fill-data.papermc.io/v1/objects/${sha}/paper-1.21.4-232.jar`;

let config: Config;
let app: FastifyInstance;
let cookies: Record<string, string>;
let paper: Server;
let wings: Server;
let wingsToken = "";
let wingsCalls: { method: string; url: string; body: string }[] = [];
// Resposta do Wings de mentira para cada pedido; padrão: aceita tudo.
let wingsReply: (method: string, url: string) => { status: number; body?: object } = () => ({ status: 202 });

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

beforeAll(async () => {
  await runMigrations(db);
  // Paper de mentira: uma versão boa, uma rc, uma que pede Java 8, uma com Java 25 e uma nova que só
  // tem build de teste (ALPHA), como nas primeiras semanas de cada versão no Paper.
  paper = createServer((request, response) => {
    const versions = [
      { version: { id: "26.2", java: { version: { minimum: 25 } } } },
      { version: { id: "26.1", java: { version: { minimum: 25 } } } },
      { version: { id: "1.21.5-rc1", java: { version: { minimum: 21 } } } },
      { version: { id: "1.21.4", java: { version: { minimum: 21 } } } },
      { version: { id: "1.12.2", java: { version: { minimum: 8 } } } },
    ];
    const build = (channel: string) => ({
      id: 232,
      channel,
      downloads: { "server:default": { url: jarUrl, checksums: { sha256: sha } } },
    });
    const latest: Record<string, object> = {
      "/v3/projects/paper/versions/26.2/builds/latest": build("ALPHA"),
      "/v3/projects/paper/versions/26.1/builds/latest": build("STABLE"),
      "/v3/projects/paper/versions/1.21.4/builds/latest": build("STABLE"),
    };
    const body = request.url === "/v3/projects/paper/versions" ? { versions } : latest[request.url ?? ""];
    response
      .writeHead(body ? 200 : 404, { "content-type": "application/json" })
      .end(JSON.stringify(body ?? {}));
  });
  // Wings de mentira: confere o token da máquina e anota cada pedido.
  wings = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      if (request.headers.authorization !== `Bearer ${wingsToken}`) {
        response.writeHead(403).end();
        return;
      }
      wingsCalls.push({ method: request.method ?? "", url: request.url ?? "", body });
      const reply = wingsReply(request.method ?? "", request.url ?? "");
      response
        .writeHead(reply.status, { "content-type": "application/json" })
        .end(JSON.stringify(reply.body ?? {}));
    });
  });
  const paperPort = await listen(paper);
  await listen(wings);
  config = loadConfig({
    DATABASE_URL: databaseUrl,
    SETUP_TOKEN: setupToken,
    LOG_LEVEL: "silent",
    SECRET_KEY: randomBytes(32).toString("hex"),
    PAPER_API_URL: `http://127.0.0.1:${paperPort}`,
  });
});

let machineId = "";

beforeEach(async () => {
  await db.execute(sql`truncate table ${users}, ${machines} cascade`);
  wingsCalls = [];
  wingsReply = () => ({ status: 202 });
  app = await buildApp({ config, db });
  const setup = await app.inject({
    method: "POST",
    url: "/api/v1/auth/setup",
    payload: { setupToken, username: "demo", password: randomBytes(24).toString("hex") },
  });
  const cookie = setup.cookies.find((c) => c.name === SESSION_COOKIE);
  cookies = cookie ? { [SESSION_COOKIE]: cookie.value } : {};
  const registered = await app.inject({
    method: "POST",
    url: "/api/v1/machines",
    cookies,
    payload: {
      name: "Máquina principal",
      address: "203.0.113.10",
      wingsHost: "127.0.0.1",
      wingsPort: (wings.address() as AddressInfo).port,
      sftpPort: 2022,
      dataDir: "/home/jamalia/wings",
    },
  });
  machineId = registered.json().machine.id;
  machineAuth = authFrom(registered.json().wingsConfig);
  wingsToken = machineAuth.replace(/^Bearer [0-9a-f]{16}\./, "");
});

let machineAuth = "";
/** Monta o "Authorization" do Wings a partir do config.yml devolvido pelo painel. */
function authFrom(wingsConfig: string) {
  const read = (name: string) =>
    JSON.parse(new RegExp(`^${name}: (".*")$`, "m").exec(wingsConfig)?.[1] ?? '""');
  return `Bearer ${read("token_id")}.${read("token")}`;
}
const remote = (method: "GET" | "POST", url: string, payload?: object, authorization = machineAuth) =>
  app.inject({ method, url: `/api/remote${url}`, headers: { authorization }, payload });
const stateOf = async (id: string) => (await db.select().from(servers).where(eq(servers.id, id)))[0]?.state;

afterEach(async () => {
  await app.close();
});

afterAll(async () => {
  await new Promise((resolve) => paper.close(resolve));
  await new Promise((resolve) => wings.close(resolve));
  await pool.end();
});

/** Servidor gravado direto no banco, como se tivesse sido criado pelo painel. */
const insertServer = async (values: Partial<typeof servers.$inferInsert> = {}) => {
  const [row] = await db
    .insert(servers)
    .values({
      machineId,
      name: "Sobrevivência",
      minecraftVersion: "1.21.4",
      paperBuild: 232,
      jarUrl,
      jarSha256: sha,
      image: `ghcr.io/pelican-eggs/yolks:java_21@sha256:${"cd".repeat(32)}`,
      memoryMb: 2048,
      port: 25601,
      ...values,
    })
    .returning();
  if (!row) throw new Error("servidor não gravado");
  return row;
};

describe("catálogo de versões", () => {
  it("lista só versões finais do Paper com uma imagem de Java que serve", async () => {
    const response = await app.inject({ url: "/api/v1/catalog/minecraft-versions", cookies });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      versions: [
        { version: "26.1", javaVersion: 25 },
        { version: "1.21.4", javaVersion: 21 },
      ],
    });
    expect((await app.inject({ url: "/api/v1/catalog/minecraft-versions" })).statusCode).toBe(401);
  });

  it("deixa de fora a versão que só tem build de teste, e a primeira da lista cria servidor", async () => {
    const response = await app.inject({ url: "/api/v1/catalog/minecraft-versions", cookies });
    const listed = (response.json().versions as { version: string }[]).map((v) => v.version);
    expect(listed).not.toContain("26.2");
    // O formulário marca a primeira da lista: ela precisa criar o servidor.
    expect(listed[0]).toBe("26.1");
    const create = (minecraftVersion: string, name: string, port: number) =>
      app.inject({
        method: "POST",
        url: "/api/v1/servers",
        cookies,
        payload: { machineId, name, minecraftVersion, memoryMb: 1024, port, eulaAccepted: true },
      });
    const alpha = await create("26.2", "Alfa", 25610);
    expect(alpha.statusCode).toBe(400);
    expect(alpha.json().error).toBe("versao_indisponivel");
    expect((await create(listed[0] ?? "", "Primeira da lista", 25611)).statusCode).toBe(202);
  });
});

describe("uso da máquina", () => {
  it("soma a memória reservada e conta os servidores; porta repetida na mesma máquina é recusada", async () => {
    await insertServer();
    await insertServer({ name: "Criativo", port: 25602, memoryMb: 1024 });
    const machine = (await app.inject({ url: `/api/v1/machines/${machineId}`, cookies })).json();
    expect(machine).toMatchObject({ memoryReservedMb: 3072, serverCount: 2 });
    const list = (await app.inject({ url: "/api/v1/machines", cookies })).json();
    expect(list.machines[0]).toMatchObject({ memoryReservedMb: 3072, serverCount: 2 });
    await expect(insertServer({ name: "Outro" })).rejects.toThrow();
  });
});

const newServer = (body: object = {}) =>
  app.inject({
    method: "POST",
    url: "/api/v1/servers",
    cookies,
    payload: {
      machineId,
      name: "Sobrevivência",
      minecraftVersion: "1.21.4",
      memoryMb: 2048,
      port: 25601,
      eulaAccepted: true,
      ...body,
    },
  });
const getServer = async (id: string) => (await app.inject({ url: `/api/v1/servers/${id}`, cookies })).json();

describe("criar servidor", () => {
  it("cria no Wings com o build do Paper fixado e registra quem aceitou a EULA", async () => {
    const response = await newServer();
    expect(response.statusCode).toBe(202);
    const server = response.json();
    expect(server).toMatchObject({
      name: "Sobrevivência",
      machineId,
      game: "minecraft-java",
      flavor: "paper",
      minecraftVersion: "1.21.4",
      memoryMb: 2048,
      port: 25601,
      state: "installing",
      joinAddress: "203.0.113.10:25601",
    });
    expect(server.eulaAcceptedAt).toEqual(expect.any(String));
    // Com a EULA aceita, o Wings liga o servidor ao fim da instalação.
    expect(wingsCalls).toEqual([
      {
        method: "POST",
        url: "/api/servers",
        body: JSON.stringify({ uuid: server.id, start_on_completion: true }),
      },
    ]);
    const [row] = await db.select().from(servers).where(eq(servers.id, server.id));
    expect(row).toMatchObject({ paperBuild: 232, jarUrl, jarSha256: sha });
    expect(row?.image).toMatch(/^ghcr\.io\/pelican-eggs\/yolks:java_21@sha256:[0-9a-f]{64}$/);
    expect(row?.eulaAcceptedBy).toEqual(expect.any(String));
    expect((await remote("GET", `/servers/${server.id}`)).json().settings.environment.EULA_ACCEPTED_AT).toBe(
      server.eulaAcceptedAt,
    );

    // Instalou e ligou: o estado acompanha os avisos do Wings e, quando ele responde, o estado ao vivo.
    await remote("POST", `/servers/${server.id}/install`, { successful: true, reinstall: false });
    await remote("POST", `/servers/${server.id}/container/status`, {
      data: { previous_state: "starting", new_state: "running" },
    });
    wingsReply = () => ({ status: 500 });
    expect((await getServer(server.id)).state).toBe("running");
    wingsReply = () => ({ status: 200, body: { state: "stopping" } });
    expect((await getServer(server.id)).state).toBe("stopping");
    expect(await stateOf(server.id)).toBe("stopping");

    const list = (await app.inject({ url: "/api/v1/servers", cookies })).json();
    expect(list.servers.map((item: { id: string }) => item.id)).toEqual([server.id]);
    const machine = (await app.inject({ url: `/api/v1/machines/${machineId}`, cookies })).json();
    expect(machine).toMatchObject({ memoryReservedMb: 2048, serverCount: 1 });
    expect((await app.inject({ url: "/api/v1/servers" })).statusCode).toBe(401);
  });

  it("sem o aceite, instala sem ligar e fica aguardando a EULA", async () => {
    const server = (await newServer({ eulaAccepted: false })).json();
    expect(server.eulaAcceptedAt).toBeNull();
    expect(wingsCalls[0]?.body).toBe(JSON.stringify({ uuid: server.id, start_on_completion: false }));
    await remote("POST", `/servers/${server.id}/install`, { successful: true });
    wingsReply = () => ({ status: 200, body: { state: "offline" } });
    expect((await getServer(server.id)).state).toBe("awaiting_eula");
    const [row] = await db.select().from(servers).where(eq(servers.id, server.id));
    expect(row?.eulaAcceptedBy).toBeNull();
  });

  it("recusa nome repetido, porta em uso, memória demais, versão desconhecida e não deixa sobra se o Wings falhar", async () => {
    expect((await newServer()).statusCode).toBe(202);
    expect((await newServer({ port: 25602 })).json().error).toBe("nome_em_uso");
    expect((await newServer({ name: "Outro" })).json().error).toBe("porta_em_uso");
    expect((await newServer({ name: "Outro", port: 2022 })).json().error).toBe("porta_em_uso");
    await db.update(machines).set({ memoryTotalMb: 4096 }).where(eq(machines.id, machineId));
    expect((await newServer({ name: "Outro", port: 25602, memoryMb: 3072 })).json().error).toBe(
      "memoria_insuficiente",
    );
    expect((await newServer({ name: "Outro", port: 25602, minecraftVersion: "1.12.2" })).json().error).toBe(
      "versao_indisponivel",
    );
    const unknownMachine = await newServer({ name: "Outro", port: 25602, machineId: randomUUID() });
    expect(unknownMachine.statusCode).toBe(404);
    expect((await newServer({ name: "Outro", port: 80 })).statusCode).toBe(400);

    wingsReply = () => ({ status: 500 });
    const down = await newServer({ name: "Outro", port: 25602 });
    expect(down.statusCode).toBe(502);
    expect(down.json().error).toBe("maquina_indisponivel");
    expect(await db.select().from(servers).where(eq(servers.name, "Outro"))).toEqual([]);
  });
});

describe("EULA e energia", () => {
  async function installed(eulaAccepted: boolean) {
    const server = (await newServer({ eulaAccepted })).json();
    await remote("POST", `/servers/${server.id}/install`, { successful: true, reinstall: false });
    wingsCalls = [];
    wingsReply = () => ({ status: 202 });
    return server.id as string;
  }
  const power = (id: string, action: string) =>
    app.inject({ method: "POST", url: `/api/v1/servers/${id}/power`, cookies, payload: { action } });
  const eula = (id: string, accepted: boolean) =>
    app.inject({ method: "POST", url: `/api/v1/servers/${id}/eula`, cookies, payload: { accepted } });

  it("sem aceite não liga; ao aceitar, grava o eula.txt, registra quem aceitou e liga", async () => {
    const id = await installed(false);
    wingsReply = () => ({ status: 200, body: { state: "offline" } });
    expect((await getServer(id)).state).toBe("awaiting_eula");
    for (const action of ["start", "restart"]) {
      const blocked = await power(id, action);
      expect(blocked.statusCode).toBe(409);
      expect(blocked.json().error).toBe("eula_pendente");
    }
    expect(wingsCalls.filter((call) => call.url.endsWith("/power"))).toEqual([]);

    const refused = await eula(id, false);
    expect(refused.statusCode).toBe(422);
    expect(refused.json().error).toBe("eula_nao_aceita");

    wingsCalls = [];
    wingsReply = () => ({ status: 202 });
    const accepted = await eula(id, true);
    expect(accepted.statusCode).toBe(202);
    expect(accepted.json().eulaAcceptedAt).toEqual(expect.any(String));
    expect(wingsCalls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `POST /api/servers/${id}/files/write?file=eula.txt`,
      `POST /api/servers/${id}/power`,
    ]);
    expect(wingsCalls[0]?.body).toMatch(/^eula=true$/m);
    expect(wingsCalls[0]?.body).toContain(accepted.json().eulaAcceptedAt);
    expect(wingsCalls[1]?.body).toBe(JSON.stringify({ action: "start" }));
    const [row] = await db.select().from(servers).where(eq(servers.id, id));
    expect(row?.eulaAcceptedAt?.toISOString()).toBe(accepted.json().eulaAcceptedAt);
    expect(row?.eulaAcceptedBy).toEqual(expect.any(String));
    expect((await remote("GET", `/servers/${id}`)).json().settings.environment.EULA_ACCEPTED_AT).toBe(
      accepted.json().eulaAcceptedAt,
    );
  });

  it("não aceita a EULA durante a instalação nem grava nada se o Wings falhar", async () => {
    const waiting = (await newServer({ name: "Instalando", port: 25603, eulaAccepted: false })).json();
    expect((await eula(waiting.id, true)).json().error).toBe("servidor_instalando");
    const id = await installed(false);
    wingsReply = () => ({ status: 503 });
    const down = await eula(id, true);
    expect(down.statusCode).toBe(502);
    expect(down.json().error).toBe("maquina_indisponivel");
    const [row] = await db.select().from(servers).where(eq(servers.id, id));
    expect(row?.eulaAcceptedAt).toBeNull();
  });

  it("liga, desliga e reinicia pelo Wings; espera a instalação; avisa máquina fora do ar", async () => {
    const waiting = (await newServer({ name: "Instalando", port: 25603 })).json();
    expect((await power(waiting.id, "start")).json().error).toBe("servidor_instalando");
    const failed = (await newServer({ name: "Falhou", port: 25604 })).json();
    await remote("POST", `/servers/${failed.id}/install`, { successful: false });
    expect((await power(failed.id, "start")).json().error).toBe("instalacao_falhou");

    const id = await installed(true);
    for (const action of ["start", "stop", "restart"]) {
      expect((await power(id, action)).statusCode).toBe(202);
    }
    expect(wingsCalls.map((call) => `${call.method} ${call.url} ${call.body}`)).toEqual(
      ["start", "stop", "restart"].map(
        (action) => `POST /api/servers/${id}/power ${JSON.stringify({ action })}`,
      ),
    );
    expect((await power(id, "kill")).statusCode).toBe(400);
    expect((await power(randomUUID(), "start")).statusCode).toBe(404);
    wingsReply = () => ({ status: 503 });
    expect((await power(id, "start")).json().error).toBe("maquina_indisponivel");
  });

  it("desligar não depende da EULA", async () => {
    const id = await installed(false);
    expect((await power(id, "stop")).statusCode).toBe(202);
  });
});

describe("apagar servidor", () => {
  it("só apaga com o nome exato; apaga no Wings e libera nome e porta", async () => {
    const server = (await newServer()).json();
    wingsCalls = [];
    const url = `/api/v1/servers/${server.id}`;
    const wrong = await app.inject({ method: "DELETE", url: `${url}?confirm=sobrevivencia`, cookies });
    expect(wrong.statusCode).toBe(422);
    expect(wrong.json().error).toBe("confirmacao_invalida");
    expect((await app.inject({ method: "DELETE", url, cookies })).statusCode).toBe(400);
    expect(wingsCalls).toEqual([]);

    wingsReply = () => ({ status: 500 });
    const confirm = encodeURIComponent("Sobrevivência");
    expect(
      (await app.inject({ method: "DELETE", url: `${url}?confirm=${confirm}`, cookies })).statusCode,
    ).toBe(502);
    expect(await db.select().from(servers).where(eq(servers.id, server.id))).toHaveLength(1);

    wingsReply = () => ({ status: 204 });
    expect(
      (await app.inject({ method: "DELETE", url: `${url}?confirm=${confirm}`, cookies })).statusCode,
    ).toBe(204);
    expect(wingsCalls.at(-1)).toMatchObject({ method: "DELETE", url: `/api/servers/${server.id}` });
    expect((await app.inject({ url, cookies })).statusCode).toBe(404);
    wingsReply = () => ({ status: 202 });
    expect((await newServer()).statusCode).toBe(202);
  });

  it("apaga do painel quando o Wings já não tem o servidor", async () => {
    const server = (await newServer()).json();
    wingsReply = () => ({ status: 404 });
    const confirm = encodeURIComponent("Sobrevivência");
    const response = await app.inject({
      method: "DELETE",
      url: `/api/v1/servers/${server.id}?confirm=${confirm}`,
      cookies,
    });
    expect(response.statusCode).toBe(204);
    expect(await db.select().from(servers).where(eq(servers.id, server.id))).toEqual([]);
  });
});

describe("rotas que o Wings chama", () => {
  it("entrega a configuração com imagem fixada, limite de memória e só a porta do jogo", async () => {
    const server = await insertServer();
    const { settings, process_configuration } = (await remote("GET", `/servers/${server.id}`)).json();
    expect(settings.uuid).toBe(server.id);
    expect(settings.container.image).toBe(server.image);
    expect(settings.build).toMatchObject({ memory_limit: 2048, swap: 0, oom_killer: true });
    expect(settings.allocations).toEqual({
      force_outgoing_ip: false,
      default: { ip: "0.0.0.0", port: 25601 },
      mappings: { "0.0.0.0": [25601] },
    });
    expect(settings.environment).toEqual({
      MINECRAFT_VERSION: "1.21.4",
      PAPER_BUILD: "232",
      PAPER_URL: jarUrl,
      PAPER_SHA256: sha,
      // Sem aceite, a instalação não grava o eula.txt.
      EULA_ACCEPTED_AT: "",
    });
    expect(settings.labels).toEqual({
      "io.jamalia.managed": "true",
      "io.jamalia.instance": "jamalia",
      "io.jamalia.server": server.id,
    });
    expect(process_configuration.stop).toEqual({ type: "command", value: "stop" });
    // O Wings não troca {{server.*}}: a porta do jogo vai escrita no server.properties.
    expect(process_configuration.configs[0].replace).toEqual([
      { match: "server-ip", replace_with: "0.0.0.0" },
      { match: "server-port", replace_with: "25601" },
      { match: "query.port", replace_with: "25601" },
    ]);

    const acceptedAt = new Date("2026-01-02T03:04:05.000Z");
    const accepted = await insertServer({ name: "Criativo", port: 25602, eulaAcceptedAt: acceptedAt });
    const env = (await remote("GET", `/servers/${accepted.id}`)).json().settings.environment;
    expect(env.EULA_ACCEPTED_AT).toBe("2026-01-02T03:04:05.000Z");
  });

  it("entrega o script que baixa o Paper conferindo o SHA-256 e prepara a pasta", async () => {
    const server = await insertServer();
    const install = (await remote("GET", `/servers/${server.id}/install`)).json();
    expect(install.container_image).toMatch(/^alpine:[\d.]+@sha256:[0-9a-f]{64}$/);
    expect(install.entrypoint).toBe("ash");
    expect(install.script).toContain('wget -q -O server.jar.part "$PAPER_URL"');
    expect(install.script).toContain("sha256sum -c");
    // Lista de jogadores permitidos ligada por padrão (E1-13).
    expect(install.script).toContain("white-list=true");
    // eula.txt só com o aceite registrado (E1-08).
    expect(install.script).toContain('if [ -n "$EULA_ACCEPTED_AT" ]');
    expect(install.script).toContain("eula=true");
    // Os arquivos voltam para o usuário do Wings, que não é root.
    expect(install.script).toContain("chown -R");
    // Os dados chegam por variável de ambiente, nunca colados no script.
    expect(install.script).not.toContain(jarUrl);
  });

  it("acompanha a instalação e os avisos de estado do Wings", async () => {
    const ok = await insertServer();
    const failed = await insertServer({ name: "Criativo", port: 25602 });
    const status = (new_state: string) => ({ data: { previous_state: "offline", new_state } });

    // Enquanto instala, aviso de estado do container não muda nada.
    expect((await remote("POST", `/servers/${ok.id}/container/status`, status("running"))).statusCode).toBe(
      204,
    );
    expect(await stateOf(ok.id)).toBe("installing");

    const done = await remote("POST", `/servers/${ok.id}/install`, { successful: true, reinstall: false });
    expect(done.statusCode).toBe(204);
    expect(await stateOf(ok.id)).toBe("offline");
    await remote("POST", `/servers/${failed.id}/install`, { successful: false });
    expect(await stateOf(failed.id)).toBe("install_failed");

    for (const state of ["starting", "running", "stopping", "offline"]) {
      await remote("POST", `/servers/${ok.id}/container/status`, status(state));
      expect(await stateOf(ok.id)).toBe(state);
    }
    expect((await remote("POST", `/servers/${ok.id}/container/status`, status("dormindo"))).statusCode).toBe(
      400,
    );
    await remote("POST", `/servers/${failed.id}/container/status`, status("running"));
    expect(await stateOf(failed.id)).toBe("install_failed");
  });

  it("lista em páginas só os servidores da máquina e marca instalação interrompida como falha", async () => {
    const first = await insertServer();
    const second = await insertServer({
      name: "Criativo",
      port: 25602,
      createdAt: new Date(Date.now() + 1000),
    });
    const page = (await remote("GET", "/servers?page=0&per_page=1")).json();
    expect(page.meta).toEqual({ current_page: 1, from: 1, last_page: 2, per_page: 1, to: 1, total: 2 });
    expect(page.data.map((item: { uuid: string }) => item.uuid)).toEqual([first.id]);
    expect(page.data[0].settings.uuid).toBe(first.id);
    expect((await remote("GET", "/servers?page=2&per_page=1")).json().data[0].uuid).toBe(second.id);

    await remote("POST", `/servers/${second.id}/install`, { successful: true });
    expect((await remote("POST", "/servers/reset")).statusCode).toBe(204);
    expect(await stateOf(first.id)).toBe("install_failed");
    expect(await stateOf(second.id)).toBe("offline");

    // Outra máquina não enxerga os servidores desta.
    const registered = await app.inject({
      method: "POST",
      url: "/api/v1/machines",
      cookies,
      payload: {
        name: "Outra",
        address: "203.0.113.11",
        wingsHost: "127.0.0.1",
        wingsPort: 8141,
        sftpPort: 2023,
        dataDir: "/srv/w",
      },
    });
    const otherAuth = authFrom(registered.json().wingsConfig);
    for (const url of [`/servers/${first.id}`, `/servers/${first.id}/install`]) {
      const other = await remote("GET", url, undefined, otherAuth);
      expect(other.statusCode).toBe(404);
      expect(other.json().errors[0].code).toBe("nao_encontrado");
    }
    expect((await remote("GET", "/servers", undefined, otherAuth)).json().meta.total).toBe(0);
    expect((await remote("GET", `/servers/${first.id}`, undefined, "Bearer errado")).statusCode).toBe(401);
  });
});

describe("configuração", () => {
  it("aceita só IPv4 em GAME_BIND_IP", () => {
    const base = { DATABASE_URL: "postgres://x/y", SETUP_TOKEN: setupToken };
    expect(loadConfig(base).gameBindIp).toBe("0.0.0.0");
    expect(loadConfig({ ...base, GAME_BIND_IP: "127.0.0.1" }).gameBindIp).toBe("127.0.0.1");
    expect(() => loadConfig({ ...base, GAME_BIND_IP: "localhost" })).toThrow(/IPv4/);
    expect(() => loadConfig({ ...base, GAME_BIND_IP: "300.0.0.1" })).toThrow(/IPv4/);
  });
});
