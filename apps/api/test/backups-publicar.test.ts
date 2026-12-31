import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { backupDefaults } from "../src/backups/backups.js";
import { loadConfig } from "../src/config.js";
import { serverBackups, serverDrafts } from "../src/db/schema.js";
import { db, type Harness, prepare, start, stop, wings } from "./apoio-revisoes.js";

// Prazos curtos: o jogo que não confirma o salvamento falha em 200 ms, não em um minuto.
Object.assign(backupDefaults, { pollMs: 5, saveTimeoutMs: 200 });

const PROPERTIES = "motd=Servidor dos amigos\nserver-port=25601\n";
const DRAFT = { minecraftVersion: "1.21.4", memoryMb: 2048, properties: { motd: "Servidor dos amigos" } };

let h: Harness;
const save = (changes: object) => h.api("PUT", "/draft", { ...DRAFT, ...changes });
const version = async (path: string) => (await h.api("GET", path)).json().version;
const publish = async (body: object = {}) =>
  h.api("POST", "/draft/publish", { baseRevision: 1, version: await version("/draft"), ...body });
const restore = async (n: number, body: object) =>
  h.api("POST", `/revisions/${n}/restore`, { version: await version(`/revisions/${n}/diff`), ...body });
const current = async () => (await h.api("GET", "/revisions")).json().currentRevision;
const backups = () => db.select().from(serverBackups);
const changes = () => wings.calls.filter((c) => /^POST \/(files\/write|sync|power|reinstall)/.test(c));
const SAVE_ON = 'POST /commands {"commands":["save-on"]}';

beforeAll(start);
afterEach(async () => {
  await h.app.close();
});
afterAll(stop);

describe("backup do mundo antes de publicar e de voltar (E2-04, E2-07)", () => {
  it("ligado: pausa a gravação, copia e liga a gravação antes de qualquer mudança no servidor", async () => {
    h = await prepare(PROPERTIES);
    wings.state = "running";
    await save({ properties: { motd: "Novo nome" } });
    wings.calls = [];
    const published = await publish();
    expect([published.statusCode, published.json().applied]).toEqual([201, "restarted"]);
    expect(published.json().backup).toMatchObject({
      kind: "publish",
      status: "ready",
      revision: 1,
      savePaused: true,
      checksum: expect.stringMatching(/^sha1:[0-9a-f]{40}$/),
    });
    const first = wings.calls.indexOf(changes()[0] ?? "");
    expect(wings.calls.findIndex((c) => c.startsWith("POST /backup"))).toBeLessThan(first);
    expect(wings.calls.indexOf(SAVE_ON)).toBeGreaterThan(-1);
    expect(wings.calls.indexOf(SAVE_ON)).toBeLessThan(first);
  });

  it("voltar faz um backup `before_revert` e traz os backups prontos da revisão de destino, do mais novo", async () => {
    h = await prepare(PROPERTIES);
    await save({ memoryMb: 3072 });
    const published = (await publish()).json();
    const base = { revision: 1, minecraftVersion: "1.21.4", paperBuild: 232, jarSha256: "2".repeat(64) };
    const [old] = await db
      .insert(serverBackups)
      .values({ ...base, serverId: h.serverId, kind: "daily", status: "ready", createdAt: new Date(0) })
      .returning();
    await db
      .insert(serverBackups)
      .values({ ...base, serverId: h.serverId, kind: "manual", status: "failed", failure: "copia_falhou" });
    const reverted = await restore(1, { baseRevision: 2 });
    expect(reverted.statusCode).toBe(201);
    expect(reverted.json().backup).toMatchObject({ kind: "before_revert", status: "ready", revision: 2 });
    expect(reverted.json().backups.map((b: { id: string }) => b.id)).toEqual([published.backup.id, old?.id]);
  });

  it("cópia que falha: 502 `backup_falhou`, nada criado, o rascunho fica e a memória volta", async () => {
    h = await prepare(PROPERTIES);
    await save({ memoryMb: 4096 });
    wings.copyFails = true;
    wings.calls = [];
    const r = await publish();
    expect([r.statusCode, r.json().error]).toEqual([502, "backup_falhou"]);
    expect([await current(), changes(), (await h.rows()).server.memoryMb]).toEqual([1, [], 2048]);
    expect(await db.select().from(serverDrafts)).toHaveLength(1);
    expect((await backups()).map((b) => [b.kind, b.status, b.failure])).toEqual([
      ["publish", "failed", "copia_falhou"],
    ]);
  });

  it("máquina fora do ar: 502 `maquina_indisponivel` e nada criado, nem a revisão", async () => {
    h = await prepare(PROPERTIES);
    await save({ memoryMb: 4096 });
    wings.down = true;
    const r = await publish();
    wings.down = false;
    expect([r.statusCode, r.json().error, await current(), (await h.rows()).server.memoryMb]).toEqual([
      502,
      "maquina_indisponivel",
      1,
      2048,
    ]);
  });

  it("sem aviso do Wings no prazo: `sem_resposta`, a gravação volta e nada é criado; o aviso atrasado ainda vale", async () => {
    h = await prepare(PROPERTIES);
    wings.state = "running";
    wings.autoFinish = false;
    h.config.backupWaitSeconds = 1;
    await save({ properties: { motd: "Novo nome" } });
    wings.calls = [];
    const r = await publish();
    expect([r.statusCode, r.json().error, await current(), changes()]).toEqual([502, "backup_falhou", 1, []]);
    const [lost] = await backups();
    expect([lost?.status, lost?.failure, wings.calls.at(-1)]).toEqual(["failed", "sem_resposta", SAVE_ON]);
    const late = await h.remote("POST", `/backups/${lost?.id}`, {
      successful: true,
      checksum: "ab",
      size: 1,
    });
    expect(late.statusCode).toBe(204);
    expect((await backups())[0]?.status).toBe("ready");
  });

  it("o jogo não confirma que salvou: 502 `backup_falhou`; backup em andamento: 409, sem criar nada", async () => {
    h = await prepare(PROPERTIES);
    wings.state = "running";
    wings.saveSilent = true;
    await save({ memoryMb: 4096 });
    const silent = await publish();
    expect([silent.statusCode, silent.json().error, await current()]).toEqual([502, "backup_falhou", 1]);
    wings.saveSilent = false;
    wings.autoFinish = false;
    expect((await h.api("POST", "/backups", {})).statusCode).toBe(202);
    const busy = await publish();
    expect([busy.statusCode, busy.json().error, await current()]).toEqual([409, "backup_em_andamento", 1]);
    expect((await h.rows()).server.memoryMb).toBe(2048);
  });

  it("aplicar de novo não faz outro backup", async () => {
    h = await prepare(PROPERTIES);
    wings.state = "running";
    await save({ properties: { motd: "Novo nome" } });
    wings.failing.add("/sync");
    expect((await publish()).json().error).toBe("revisao_nao_aplicada");
    wings.failing.clear();
    wings.calls = [];
    const again = await h.api("POST", "/revisions/apply");
    expect([again.statusCode, again.json().backup]).toEqual([200, undefined]);
    expect(wings.calls.filter((c) => c.startsWith("POST /backup") || c.startsWith("POST /commands"))).toEqual(
      [],
    );
    expect(await backups()).toHaveLength(1);
  });
});

describe("BACKUP_WAIT_SECONDS", () => {
  const env = { DATABASE_URL: "postgres://x", SETUP_TOKEN: "x".repeat(24) };
  it("padrão de 600 s, de 1 a 3600", () => {
    expect(loadConfig(env).backupWaitSeconds).toBe(600);
    expect(loadConfig({ ...env, BACKUP_WAIT_SECONDS: "3600" }).backupWaitSeconds).toBe(3600);
    for (const bad of ["0", "3601", "dez", "1.5"]) {
      expect(() => loadConfig({ ...env, BACKUP_WAIT_SECONDS: bad })).toThrow("BACKUP_WAIT_SECONDS");
    }
  });
});
