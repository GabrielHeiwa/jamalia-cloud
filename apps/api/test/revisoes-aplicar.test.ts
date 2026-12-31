import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { RevisionConfig } from "../src/db/schema.js";
import { ApplyFailed, type ApplyOptions, applyRevision } from "../src/revisions/apply.js";
import { type RevisionRow, type Secrets, serial } from "../src/revisions/store.js";
import {
  db,
  firstAndNext,
  type Harness,
  jarOf,
  nextRevision,
  prepare,
  start,
  stop,
  wings,
} from "./apoio-revisoes.js";

const PROPERTIES = [
  "# Minecraft server properties",
  "motd=Servidor dos amigos",
  "server-port=25601",
  "difficulty=easy",
  "rcon.password=segredo-antigo",
  "",
].join("\n");
/** As chaves da revisão 1 que sai do PROPERTIES (sem a porta e sem a senha). */
const KEYS = { motd: "Servidor dos amigos", difficulty: "easy" };
const jar = jarOf("26.1", 40);
const VERSION_26 = { minecraftVersion: "26.1", paperBuild: 40, jarUrl: jar.url, jarSha256: jar.sha256 };
/** O servidor como estava antes da revisão 2. */
const BACK_TO_1 = { state: "offline", appliedRevision: 1, pendingRevision: null, minecraftVersion: "1.21.4" };
let h: Harness;

const SECRET = { "rcon.password": "segredo-antigo" };
/** Revisão 1 a partir da máquina e uma revisão 2 com `change`; devolve as duas. */
const revisions = (change: Partial<RevisionConfig>, secrets: Secrets = SECRET) =>
  firstAndNext(h, change, secrets);
/** A revisão seguinte igual a `like` (o que Voltar cria). */
const again = (like: RevisionRow) => nextRevision(h, like.config, SECRET);

async function apply(from: RevisionRow, to: RevisionRow, options: ApplyOptions = { pollMs: 5 }) {
  const { server, machine } = await h.rows();
  const key = h.config.secretKey ?? Buffer.alloc(0);
  return serial(h.serverId, () => applyRevision(db, { server, machine, key }, from, to, options));
}

const powers = () => wings.calls.filter((call) => call.startsWith("POST /power"));

describe("aplicar uma revisão no servidor (E2-02)", () => {
  beforeAll(start);
  afterEach(async () => {
    vi.restoreAllMocks();
    await h.app.close();
  });
  afterAll(stop);

  it("CPU e disco valem na hora, sem reiniciar, e chegam ao Wings", async () => {
    h = await prepare(PROPERTIES);
    wings.state = "running";
    const { first, second } = await revisions({ cpuPercent: 200, diskMb: 10240 });
    expect(await apply(first, second)).toBe("live");
    expect(wings.calls).toContain("POST /sync");
    expect(powers()).toEqual([]);
    expect(wings.disk.get("server.properties")).toBe(PROPERTIES);
    const { server } = await h.rows();
    expect(server).toMatchObject({ appliedRevision: 2, cpuPercent: 200, diskMb: 10240 });
    const remote = (await h.remote("GET", `/servers/${h.serverId}`)).json();
    expect(remote.settings.build).toMatchObject({ cpu_limit: 200, disk_space: 10240 });
  });

  it("desligado: grava o server.properties e vale no próximo ligar, sem reiniciar", async () => {
    h = await prepare(PROPERTIES);
    const { first, second } = await revisions(
      { memoryMb: 4096, properties: { motd: "Novo nome", pvp: "false" } },
      { "rcon.password": "segredo-novo" },
    );
    expect(await apply(first, second)).toBe("next_start");
    expect(powers()).toEqual([]);
    // Comentário e porta ficam; difficulty saiu da revisão; a chave nova vai no fim.
    expect(wings.disk.get("server.properties")).toBe(
      "# Minecraft server properties\nmotd=Novo nome\nserver-port=25601\nrcon.password=segredo-novo\npvp=false\n",
    );
    expect((await h.rows()).server).toMatchObject({ appliedRevision: 2, memoryMb: 4096, state: "offline" });
  });

  it("ligado: memória ou server.properties reiniciam o servidor", async () => {
    h = await prepare(PROPERTIES);
    wings.state = "running";
    const { first, second } = await revisions({ properties: { ...KEYS, difficulty: "hard" } });
    expect(await apply(first, second)).toBe("restarted");
    expect(powers()).toEqual(['POST /power {"action":"restart"}']);
    expect(wings.calls.indexOf("POST /sync")).toBeLessThan(wings.calls.indexOf(powers()[0] ?? ""));
    expect(wings.disk.get("server.properties")).toContain("difficulty=hard\n");
  });

  it("troca de versão: desliga, troca o jar e liga de novo quando a instalação termina", async () => {
    h = await prepare(PROPERTIES);
    wings.state = "running";
    const { first, second } = await revisions(VERSION_26);
    expect(await apply(first, second)).toBe("reinstalling");
    expect(wings.calls.filter((call) => call.startsWith("POST"))).toEqual([
      "POST /sync",
      'POST /power {"action":"stop"}',
      "POST /reinstall",
    ]);
    expect((await h.rows()).server).toMatchObject({
      state: "installing",
      appliedRevision: 1,
      pendingRevision: 2,
      startAfterInstall: true,
      minecraftVersion: "26.1",
    });
    // A instalação lê o jar novo das colunas do servidor.
    const install = (await h.remote("GET", `/servers/${h.serverId}`)).json();
    expect(JSON.stringify(install)).toContain(VERSION_26.jarSha256);

    wings.calls = [];
    const done = await h.remote("POST", `/servers/${h.serverId}/install`, {
      successful: true,
      reinstall: true,
    });
    expect(done.statusCode).toBe(204);
    expect((await h.rows()).server).toMatchObject({
      state: "offline",
      appliedRevision: 2,
      pendingRevision: null,
      startAfterInstall: false,
    });
    // O Wings só deixa de estar instalando depois da resposta: o pedido de ligar vem depois.
    wings.installing = false;
    await vi.waitFor(() => expect(wings.state).toBe("running"), { timeout: 3000 });
    expect(powers()).toEqual(['POST /power {"action":"start"}']);
  });

  it("troca de versão que falha volta para a revisão aplicada e não liga se estava desligado", async () => {
    h = await prepare(PROPERTIES);
    const { first, second } = await revisions({
      ...VERSION_26,
      properties: { ...KEYS, motd: "Na versão nova" },
    });
    expect(await apply(first, second)).toBe("reinstalling");
    expect(powers()).toEqual([]);
    expect(wings.disk.get("server.properties")).toContain("motd=Na versão nova");
    await h.remote("POST", `/servers/${h.serverId}/install`, { successful: false, reinstall: true });
    expect((await h.rows()).server).toMatchObject({ ...BACK_TO_1, jarSha256: "2".repeat(64) });
    expect(wings.disk.get("server.properties")).toBe(PROPERTIES);
    expect(powers()).toEqual([]);
  });

  it("Wings reiniciado no meio da troca do jar: volta para a revisão aplicada", async () => {
    h = await prepare(PROPERTIES);
    const { first, second } = await revisions({ minecraftVersion: "1.20.6", paperBuild: 151 });
    expect(await apply(first, second)).toBe("reinstalling");
    expect((await h.remote("POST", "/servers/reset")).statusCode).toBe(204);
    expect((await h.rows()).server).toMatchObject(BACK_TO_1);
  });

  it("máquina fora do ar: ApplyFailed, e o servidor fica na revisão aplicada", async () => {
    h = await prepare(PROPERTIES);
    const { first, second } = await revisions({ memoryMb: 4096 });
    wings.failing.add("/sync");
    await expect(apply(first, second)).rejects.toBeInstanceOf(ApplyFailed);
    expect((await h.rows()).server).toMatchObject({ appliedRevision: 1, memoryMb: 2048 });
    // Tentar de novo com a máquina de volta aplica.
    wings.failing.clear();
    expect(await apply(first, second)).toBe("next_start");
    expect((await h.rows()).server).toMatchObject({ appliedRevision: 2, memoryMb: 4096 });
  });

  it("servidor que não desliga a tempo: não troca o jar", async () => {
    h = await prepare(PROPERTIES);
    wings.state = "running";
    wings.stuck = true;
    const { first, second } = await revisions({ minecraftVersion: "1.20.6", paperBuild: 151 });
    await expect(apply(first, second, { pollMs: 5, stopTimeoutMs: 30 })).rejects.toBeInstanceOf(ApplyFailed);
    expect(wings.calls).not.toContain("POST /reinstall");
    expect((await h.rows()).server).toMatchObject(BACK_TO_1);
  });

  it("falha depois de gravar o arquivo: ele volta; se não voltar, a aplicação seguinte acerta", async () => {
    h = await prepare(PROPERTIES);
    const { first, second } = await revisions({ properties: { ...KEYS, motd: "novo" } });
    wings.failing.add("/sync");
    await expect(apply(first, second)).rejects.toBeInstanceOf(ApplyFailed);
    expect(wings.disk.get("server.properties")).toBe(PROPERTIES);
    // Agora a escrita que desfaz também falha: o servidor fica na 1 e o erro avisa do arquivo.
    const real = globalThis.fetch;
    let writes = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      String(input).includes("/files/write") && ++writes > 1
        ? Promise.resolve(new Response(null, { status: 503 }))
        : real(input, init),
    );
    await expect(apply(first, second)).rejects.toThrow("O server.properties não voltou para a revisão 1.");
    vi.restoreAllMocks();
    wings.failing.clear();
    expect((await h.rows()).server.appliedRevision).toBe(1);
    expect(wings.disk.get("server.properties")).toContain("motd=novo");
    // Voltar para a 1 cria a revisão 3, igual à 1: o disco volta, e vale no próximo ligar.
    expect(await apply(first, await again(first))).toBe("next_start");
    expect((await h.rows()).server.appliedRevision).toBe(3);
    expect(wings.disk.get("server.properties")).toBe(PROPERTIES);
  });

  it("o aviso de fim da troca do jar espera a vez na fila do servidor", async () => {
    h = await prepare(PROPERTIES);
    const { first, second } = await revisions(VERSION_26);
    expect(await apply(first, second)).toBe("reinstalling");
    let seen: number | null = null;
    const busy = serial(h.serverId, async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      seen = (await h.rows()).server.appliedRevision;
    });
    const done = h.remote("POST", `/servers/${h.serverId}/install`, { successful: true, reinstall: true });
    await Promise.all([busy, done]);
    expect(seen).toBe(1);
    expect((await h.rows()).server).toMatchObject({ appliedRevision: 2, pendingRevision: null });
  });
});
