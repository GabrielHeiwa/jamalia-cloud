import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { serverRevisions, servers } from "../src/db/schema.js";
import { HistoryUnavailable, RevisionRepos } from "../src/revisions/git.js";
import {
  bootstrapRevisions,
  ensureRevisions,
  Installing,
  openSecrets,
  revisionContext,
} from "../src/revisions/store.js";
import { WingsUnavailable } from "../src/servers/wings.js";
import { db, type Harness, prepare, start, stop, wings } from "./apoio-revisoes.js";

const PROPERTIES =
  "#Minecraft server properties\nmotd=Servidor dos amigos\nserver-port=25601\nwhite-list=true\n" +
  "difficulty=normal\nenable-rcon=true\nrcon.password=segredo-do-rcon\nlevel-name=world\n";

let h: Harness;
let repos: RevisionRepos;
const git = (...args: string[]) =>
  execFileSync("git", ["-C", join(h.config.revisionsDir, h.serverId), ...args], { encoding: "utf8" }).trim();
const revisions = () => db.select().from(serverRevisions).where(eq(serverRevisions.serverId, h.serverId));
async function ensure() {
  const { server, machine } = await h.rows();
  return ensureRevisions(db, h.config, repos, server, machine);
}
async function setUp(serverProperties?: string) {
  h = await prepare(serverProperties);
  repos = new RevisionRepos(h.config.revisionsDir);
}

beforeAll(start);
afterEach(async () => {
  vi.restoreAllMocks();
  await h.app.close();
});
afterAll(stop);

describe("revisão 1 a partir do estado atual", () => {
  it("guarda o server.properties sem as chaves do painel e com as senhas cifradas", async () => {
    await setUp(PROPERTIES);
    const row = await ensure();
    expect(row).toMatchObject({ number: 1, authorId: null, authorName: null, restoredFrom: null });
    expect(row.config).toEqual({
      minecraftVersion: "1.21.4",
      paperBuild: 232,
      jarUrl: "https://fill-data.papermc.io/v1/objects/x/paper-1.21.4-232.jar",
      jarSha256: "2".repeat(64),
      image: "ghcr.io/pelican-eggs/yolks:java_21",
      memoryMb: 2048,
      cpuPercent: null,
      diskMb: null,
      properties: {
        motd: "Servidor dos amigos",
        difficulty: "normal",
        "enable-rcon": "true",
        "level-name": "world",
      },
      plugins: [],
    });
    expect(JSON.stringify(await revisions())).not.toContain("segredo-do-rcon");
    const key = h.config.secretKey ?? Buffer.alloc(0);
    expect(openSecrets(key, row.secretsEncrypted, revisionContext(h.serverId, 1))).toEqual({
      "rcon.password": "segredo-do-rcon",
    });
    // A senha cifrada para a revisão 1 não abre como se fosse de outra revisão.
    expect(() => openSecrets(key, row.secretsEncrypted, revisionContext(h.serverId, 2))).toThrow();
    expect((await h.rows()).server.appliedRevision).toBe(1);
    // Só leu o arquivo: o servidor não mudou.
    expect(wings.calls).toEqual(["GET /files/contents server.properties"]);
  });

  it("faz o commit da revisão 1 no git do servidor, sem a senha", async () => {
    await setUp(PROPERTIES);
    const row = await ensure();
    expect(git("rev-parse", "HEAD")).toBe(row.commit);
    expect(git("log", "--format=%s|%an")).toBe(
      "Revisão 1: estado do servidor ao ativar as revisões|Jamalia Cloud",
    );
    expect(git("show", "HEAD:server.properties")).toBe(
      "difficulty=normal\nenable-rcon=true\nlevel-name=world\nmotd=Servidor dos amigos",
    );
    expect(JSON.parse(git("show", "HEAD:servidor.json")).senhas).toEqual(["rcon.password"]);
    expect(git("log", "-p", "--all")).not.toContain("segredo-do-rcon");
  });

  it("servidor sem server.properties vira a revisão 1 sem chaves", async () => {
    await setUp();
    const row = await ensure();
    expect(row.config.properties).toEqual({});
    expect(row.secretsEncrypted).toBeNull();
  });

  it("cria uma só revisão 1, ao subir a API duas vezes ou com pedidos ao mesmo tempo", async () => {
    await setUp(PROPERTIES);
    const [a, b] = await Promise.all([ensure(), ensure()]);
    expect(a.commit).toBe(b.commit);
    await bootstrapRevisions(db, h.config, repos, h.app.log);
    expect((await revisions()).map((row) => row.number)).toEqual([1]);
    expect(git("rev-list", "--count", "HEAD")).toBe("1");
  });

  it("ao subir a API, cria a revisão 1 de quem ainda não tem e adia quem está instalando", async () => {
    await setUp(PROPERTIES);
    await db.update(servers).set({ state: "installing" }).where(eq(servers.id, h.serverId));
    await bootstrapRevisions(db, h.config, repos, h.app.log);
    expect(await revisions()).toEqual([]);
    await db.update(servers).set({ state: "offline" }).where(eq(servers.id, h.serverId));
    await bootstrapRevisions(db, h.config, repos, h.app.log);
    expect((await revisions()).map((row) => row.number)).toEqual([1]);
  });

  it("espera a instalação e a máquina, sem criar nada pela metade", async () => {
    await setUp(PROPERTIES);
    await db.update(servers).set({ state: "installing" }).where(eq(servers.id, h.serverId));
    await expect(ensure()).rejects.toBeInstanceOf(Installing);
    await db.update(servers).set({ state: "offline" }).where(eq(servers.id, h.serverId));
    wings.down = true;
    await expect(ensure()).rejects.toBeInstanceOf(WingsUnavailable);
    expect(await revisions()).toEqual([]);
    expect(existsSync(join(h.config.revisionsDir, h.serverId))).toBe(false);
    wings.down = false;
    expect((await ensure()).number).toBe(1);
  });

  it("senha que segue na linha seguinte fica inteira entre as senhas, fora do git", async () => {
    await setUp("motd=Oi\nrcon.password=parte\\\n    MARCA-FINAL\nmotd2   hello\n");
    const row = await ensure();
    expect(row.config.properties).toEqual({ motd: "Oi", motd2: "hello" });
    const key = h.config.secretKey ?? Buffer.alloc(0);
    expect(openSecrets(key, row.secretsEncrypted, revisionContext(h.serverId, 1))).toEqual({
      "rcon.password": "parteMARCA-FINAL",
    });
    expect(git("log", "-p", "--all")).not.toContain("MARCA");
  });

  it("se o banco ou o git falharem, git e banco seguem com as mesmas revisões", async () => {
    await setUp(PROPERTIES);
    vi.spyOn(db, "insert").mockImplementationOnce(() => {
      throw new Error("banco caiu");
    });
    await expect(ensure()).rejects.toThrow("banco caiu");
    expect(existsSync(join(h.config.revisionsDir, h.serverId))).toBe(false);
    const proto = RevisionRepos.prototype as unknown as Record<"git", () => Promise<string>>;
    vi.spyOn(proto, "git").mockRejectedValueOnce(new Error("ocupado"));
    await expect(ensure()).rejects.toBeInstanceOf(HistoryUnavailable);
    vi.restoreAllMocks();
    expect((await ensure()).number).toBe(1);
    expect(git("rev-list", "--count", "HEAD")).toBe("1");
  });
});
