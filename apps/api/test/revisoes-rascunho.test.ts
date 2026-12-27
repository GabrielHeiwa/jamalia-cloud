import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { serverDrafts } from "../src/db/schema.js";
import { latestRevision } from "../src/revisions/store.js";
import { db, type Harness, nextRevision, prepare, start, stop, wings } from "./apoio-revisoes.js";

const PROPERTIES =
  "motd=Servidor dos amigos\nserver-port=25601\ndifficulty=normal\nenable-rcon=true\nrcon.password=segredo-do-rcon\n";
const DRAFT = {
  minecraftVersion: "1.21.4",
  memoryMb: 2048,
  properties: { motd: "Servidor dos amigos", difficulty: "normal", "enable-rcon": "true" },
};

let h: Harness;
const save = (changes: object) => h.api("PUT", "/draft", { ...DRAFT, ...changes });
const error = async (changes: object) => {
  const response = await save(changes);
  return [response.statusCode, response.json().error];
};

beforeAll(start);
afterEach(async () => {
  await h.app.close();
});
afterAll(stop);

describe("rascunho (E2-01)", () => {
  it("sem rascunho, mostra a revisão atual sem diferenças", async () => {
    h = await prepare(PROPERTIES);
    const draft = await h.api("GET", "/draft");
    expect(draft.statusCode).toBe(200);
    expect(draft.json()).toEqual({
      saved: false,
      baseRevision: 1,
      version: expect.stringMatching(/^[0-9a-f]{16}$/),
      config: {
        minecraftVersion: "1.21.4",
        paperBuild: 232,
        memoryMb: 2048,
        cpuPercent: null,
        diskMb: null,
        properties: DRAFT.properties,
        secretKeys: ["rcon.password"],
        plugins: [],
      },
      updatedAt: null,
      updatedBy: null,
      changes: [],
      needs: "nothing",
      reasons: [],
      downgrade: false,
    });
  });

  it("cada gravação muda a versão do rascunho; ler de novo não muda", async () => {
    h = await prepare(PROPERTIES);
    const empty = (await h.api("GET", "/draft")).json().version;
    const first = (await save({ memoryMb: 4096 })).json().version;
    const again = (await save({ memoryMb: 4096 })).json().version;
    expect(new Set([empty, first, again]).size).toBe(3);
    expect((await h.api("GET", "/draft")).json().version).toBe(again);
    await h.api("DELETE", "/draft");
    expect((await h.api("GET", "/draft")).json().version).toBe(empty);
  });

  it("a versão muda no mesmo milissegundo e depois de descartar e salvar de novo", async () => {
    h = await prepare(PROPERTIES);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    const seen = new Set<string>();
    for (const cpuPercent of [125, 150, 125]) {
      seen.add((await save({ cpuPercent })).json().version);
      await h.api("DELETE", "/draft");
    }
    vi.restoreAllMocks();
    expect(seen.size).toBe(3);
  });

  it("depois de uma publicação que não chegou ao servidor, a prévia conta o pendente", async () => {
    h = await prepare(PROPERTIES);
    await h.api("GET", "/draft");
    // A revisão 2 trocou a memória, mas o servidor ficou na revisão 1.
    await nextRevision(h, { memoryMb: 4096 }, { "rcon.password": "segredo-do-rcon" });
    const pending =
      "O servidor ainda está na revisão 1: a revisão 2 não chegou a ele, e o que ficou pendente entra junto.";
    expect((await h.api("GET", "/draft")).json()).toMatchObject({
      baseRevision: 2,
      changes: [],
      needs: "restart",
      reasons: [pending],
    });
    // Mudar só a CPU valeria na hora, mas a memória pendente pede reiniciar.
    expect((await save({ memoryMb: 4096, cpuPercent: 150 })).json()).toMatchObject({
      changes: [{ kind: "setting", key: "cpuPercent", change: "changed", from: null, to: 150 }],
      needs: "restart",
      reasons: [pending],
    });
  });

  it("recusa caracteres de controle e não mostra pedaço de senha em duas linhas", async () => {
    h = await prepare(`${PROPERTIES}rcon.password=parte\\\n    MARCA-FINAL\n`);
    for (const motd of ["pre\0pos", "a\u0007b", "a\u007fb"]) {
      expect(await error({ properties: { ...DRAFT.properties, motd } })).toEqual([400, "valor_invalido"]);
    }
    expect(await error({ secrets: { "rcon.password": "pre\0pos" } })).toEqual([400, "valor_invalido"]);
    const draft = await h.api("GET", "/draft");
    expect(draft.json().saved).toBe(false);
    expect(draft.json().config.properties).toEqual(DRAFT.properties);
    const saved = await save({ properties: { ...DRAFT.properties, motd: "a\tb" } });
    expect(saved.statusCode).toBe(200);
    expect(draft.body + saved.body).not.toContain("MARCA");
  });

  it("salvar grava só o rascunho e mostra as diferenças, sem o valor das senhas", async () => {
    h = await prepare(PROPERTIES);
    const saved = await save({
      memoryMb: 4096,
      properties: { motd: "Novo nome", "enable-rcon": "true", "max-players": "10" },
      secrets: { "rcon.password": "senha-nova-do-rcon", "management-server-secret": "outra-senha" },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({
      saved: true,
      baseRevision: 1,
      updatedBy: "dono",
      needs: "restart",
      downgrade: false,
    });
    expect(saved.json().changes).toEqual([
      { kind: "setting", key: "memoryMb", change: "changed", from: 2048, to: 4096 },
      { kind: "property", key: "difficulty", change: "removed", from: "normal" },
      { kind: "property", key: "max-players", change: "added", to: "10" },
      { kind: "property", key: "motd", change: "changed", from: "Servidor dos amigos", to: "Novo nome" },
      { kind: "secret", key: "management-server-secret", change: "added" },
      { kind: "secret", key: "rcon.password", change: "changed" },
    ]);
    expect(saved.json().config.secretKeys).toEqual(["management-server-secret", "rcon.password"]);
    expect((await h.api("GET", "/draft")).json()).toEqual(saved.json());
    // O servidor, o git e as revisões ficam como estavam.
    expect(wings.calls).toEqual(["GET /files/contents server.properties"]);
    expect((await latestRevision(db, h.serverId))?.number).toBe(1);
    const git = execFileSync("git", ["-C", join(h.config.revisionsDir, h.serverId), "log", "-p", "--all"], {
      encoding: "utf8",
    });
    expect(git).not.toContain("Novo nome");
    const row = await db.select().from(serverDrafts).where(eq(serverDrafts.serverId, h.serverId));
    expect(JSON.stringify(row) + saved.body).not.toMatch(/senha-nova-do-rcon|outra-senha|segredo-do-rcon/);
  });

  it("senha que não vem fica; null apaga", async () => {
    h = await prepare(PROPERTIES);
    expect((await save({ memoryMb: 3072 })).json().changes).toEqual([
      { kind: "setting", key: "memoryMb", change: "changed", from: 2048, to: 3072 },
    ]);
    const removed = await save({ secrets: { "rcon.password": null } });
    expect(removed.json()).toMatchObject({
      needs: "restart",
      changes: [{ kind: "secret", key: "rcon.password", change: "removed" }],
    });
    expect(removed.json().config.secretKeys).toEqual([]);
  });

  it("CPU e disco valem sem reiniciar; null volta ao padrão da instalação", async () => {
    h = await prepare(PROPERTIES);
    expect((await save({ cpuPercent: null, diskMb: null })).json()).toMatchObject({
      needs: "nothing",
      changes: [],
      config: { cpuPercent: null, diskMb: null },
    });
    expect((await save({ cpuPercent: 200, diskMb: 10240 })).json()).toMatchObject({
      needs: "live",
      changes: [
        { kind: "setting", key: "cpuPercent", change: "changed", from: null, to: 200 },
        { kind: "setting", key: "diskMb", change: "changed", from: null, to: 10240 },
      ],
    });
  });

  it("trocar a versão fixa o build estável mais novo e avisa quando é mais antiga", async () => {
    h = await prepare(PROPERTIES);
    const newer = (await save({ minecraftVersion: "26.1" })).json();
    expect(newer).toMatchObject({
      needs: "reinstall",
      downgrade: false,
      config: { minecraftVersion: "26.1", paperBuild: 40 },
    });
    expect(newer.changes).toEqual([
      { kind: "setting", key: "minecraftVersion", change: "changed", from: "1.21.4", to: "26.1" },
      { kind: "setting", key: "paperBuild", change: "changed", from: 232, to: 40 },
    ]);
    const [draft] = await db.select().from(serverDrafts).where(eq(serverDrafts.serverId, h.serverId));
    expect(draft?.config.image).toContain("java_25");
    expect((await save({ minecraftVersion: "1.20.6" })).json()).toMatchObject({
      needs: "reinstall",
      downgrade: true,
    });
    expect(await error({ minecraftVersion: "1.8.8" })).toEqual([400, "versao_indisponivel"]);
  });

  it("recusa chaves do painel, senhas fora de secrets e valores perigosos", async () => {
    h = await prepare(PROPERTIES);
    const properties = DRAFT.properties;
    expect(await error({ properties: { ...properties, "server-port": "25565" } })).toEqual([
      400,
      "chave_gerenciada",
    ]);
    expect(await error({ properties: { ...properties, "white-list": "false" } })).toEqual([
      400,
      "chave_gerenciada",
    ]);
    expect(await error({ properties: { ...properties, "rcon.password": "x" } })).toEqual([
      400,
      "chave_secreta",
    ]);
    expect(await error({ properties: { ...properties, motd: "a\nop=Steve" } })).toEqual([
      400,
      "valor_invalido",
    ]);
    expect(await error({ properties: { ...properties, motd: "{{server.build.default.port}}" } })).toEqual([
      400,
      "valor_invalido",
    ]);
    expect(await error({ secrets: { "rcon.password": "a\nb" } })).toEqual([400, "valor_invalido"]);
    expect(await error({ properties: { "chave com espaço": "x" } })).toEqual([400, "dados_invalidos"]);
    expect(await error({ secrets: { motd: "x" } })).toEqual([400, "dados_invalidos"]);
    expect(await error({ memoryMb: 512 })).toEqual([400, "dados_invalidos"]);
    expect((await h.api("GET", "/draft")).json().saved).toBe(false);
  });

  it("descartar volta para a revisão atual", async () => {
    h = await prepare(PROPERTIES);
    await save({ memoryMb: 4096 });
    expect((await h.api("DELETE", "/draft")).statusCode).toBe(204);
    expect((await h.api("GET", "/draft")).json()).toMatchObject({ saved: false, changes: [] });
    expect((await h.api("DELETE", "/draft")).statusCode).toBe(204);
  });
});
