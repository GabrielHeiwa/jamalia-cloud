import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type RevisionConfig, servers } from "../src/db/schema.js";
import { RevisionRepos } from "../src/revisions/git.js";
import {
  addRevision,
  bootstrapRevisions,
  ensureRevisions,
  latestRevision,
  serial,
} from "../src/revisions/store.js";
import { db, type Harness, prepare, start, stop, wings } from "./apoio-revisoes.js";

const PROPERTIES =
  "motd=Servidor dos amigos\nserver-port=25601\nwhite-list=true\ndifficulty=normal\n" +
  "enable-rcon=true\nrcon.password=segredo-do-rcon\n";

let h: Harness;
beforeAll(start);
afterEach(async () => {
  vi.restoreAllMocks();
  await h.app.close();
});
afterAll(stop);

describe("histórico de revisões", () => {
  it("lista e mostra a revisão 1, sem a senha e sem os dados internos da instalação", async () => {
    h = await prepare(PROPERTIES);
    const list = await h.api("GET", "/revisions");
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual({
      currentRevision: 1,
      appliedRevision: 1,
      revisions: [
        {
          number: 1,
          createdAt: expect.any(String),
          author: null,
          note: "Estado do servidor ao ativar as revisões",
          restoredFrom: null,
          commit: expect.stringMatching(/^[0-9a-f]{40}$/),
        },
      ],
    });
    const one = await h.api("GET", "/revisions/1");
    expect(one.statusCode).toBe(200);
    expect(one.json()).toEqual({
      ...list.json().revisions[0],
      config: {
        minecraftVersion: "1.21.4",
        paperBuild: 232,
        memoryMb: 2048,
        cpuPercent: null,
        diskMb: null,
        properties: { motd: "Servidor dos amigos", difficulty: "normal", "enable-rcon": "true" },
        secretKeys: ["rcon.password"],
        plugins: [],
      },
    });
    expect(list.body + one.body).not.toContain("segredo-do-rcon");
    expect(wings.calls).toEqual(["GET /files/contents server.properties"]);
  });

  it("pede para esperar a instalação e avisa da máquina fora do ar", async () => {
    h = await prepare(PROPERTIES);
    await db.update(servers).set({ state: "installing" }).where(eq(servers.id, h.serverId));
    const installing = await h.api("GET", "/revisions");
    expect([installing.statusCode, installing.json().error]).toEqual([409, "servidor_instalando"]);
    await db.update(servers).set({ state: "offline" }).where(eq(servers.id, h.serverId));
    wings.down = true;
    const down = await h.api("GET", "/revisions/1");
    expect([down.statusCode, down.json().error]).toEqual([502, "maquina_indisponivel"]);
  });

  it("falha no git vira 503 sem criar nada, e o detalhe não mostra pedaço de senha", async () => {
    h = await prepare("motd=Oi\nrcon.password=parte\\\n  MARCA-FINAL\n");
    const proto = RevisionRepos.prototype as unknown as Record<"git", () => Promise<string>>;
    vi.spyOn(proto, "git").mockRejectedValueOnce(new Error("ocupado"));
    const failed = await h.api("GET", "/revisions");
    expect([failed.statusCode, failed.json().error]).toEqual([503, "historico_indisponivel"]);
    vi.restoreAllMocks();
    const one = await h.api("GET", "/revisions/1");
    expect(one.json()).toMatchObject({ number: 1, config: { properties: { motd: "Oi" } } });
    expect(one.json().config.secretKeys).toEqual(["rcon.password"]);
    expect(one.body).not.toContain("MARCA");
  });

  it("responde 404 para revisão ou servidor que não existe e apaga o git junto com o servidor", async () => {
    h = await prepare(PROPERTIES);
    expect((await h.api("GET", "/revisions/7")).json()).toMatchObject({ error: "nao_encontrado" });
    const other = await h.app.inject({
      method: "GET",
      url: "/api/v1/servers/00000000-0000-4000-8000-000000000000/revisions",
      cookies: h.cookies,
    });
    expect(other.statusCode).toBe(404);
    const removed = await h.api("DELETE", `?confirm=${encodeURIComponent("Sobrevivência")}`);
    expect(removed.statusCode).toBe(204);
    expect(existsSync(join(h.config.revisionsDir, h.serverId))).toBe(false);
    expect((await h.api("GET", "/revisions")).statusCode).toBe(404);
  });

  it("volume novo sem o git: refaz o histórico a partir do banco antes da revisão nova", async () => {
    h = await prepare(PROPERTIES);
    expect((await h.api("GET", "/revisions")).statusCode).toBe(200);
    const dir = join(h.config.revisionsDir, h.serverId);
    await rm(dir, { recursive: true });
    const repos = new RevisionRepos(h.config.revisionsDir);
    const first = await latestRevision(db, h.serverId);
    const two = await serial(h.serverId, () =>
      addRevision(db, repos, h.config.secretKey as Buffer, h.serverId, {
        config: { ...(first?.config as RevisionConfig), memoryMb: 4096 },
        secrets: {},
        authorId: null,
        authorName: "dono",
        note: null,
        restoredFrom: null,
        message: "publica o rascunho",
      }),
    );
    const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
    expect(git("log", "--format=%s")).toBe(
      "Revisão 2: publica o rascunho\nRevisão 1: estado do servidor ao ativar as revisões",
    );
    expect(JSON.parse(git("show", "HEAD~1:servidor.json")).senhas).toEqual(["rcon.password"]);
    const list = (await h.api("GET", "/revisions")).json().revisions;
    expect(list.map((r: { commit: string }) => r.commit).sort()).toEqual(
      [two.commit, git("rev-parse", "HEAD~1")].sort(),
    );
  });

  it("a pasta do git some entre conferir e gravar: refaz a cadeia e o git bate com o banco", async () => {
    h = await prepare(PROPERTIES);
    expect((await h.api("GET", "/revisions")).statusCode).toBe(200);
    const dir = join(h.config.revisionsDir, h.serverId);
    const repos = new RevisionRepos(h.config.revisionsDir);
    const has = repos.has.bind(repos);
    vi.spyOn(repos, "has").mockImplementationOnce((id: string) => {
      const found = has(id);
      rmSync(dir, { recursive: true });
      return found;
    });
    const first = await latestRevision(db, h.serverId);
    const two = await serial(h.serverId, () =>
      addRevision(db, repos, h.config.secretKey as Buffer, h.serverId, {
        config: { ...(first?.config as RevisionConfig), memoryMb: 4096 },
        secrets: {},
        authorId: null,
        authorName: "dono",
        note: null,
        restoredFrom: null,
        message: "publica o rascunho",
      }),
    );
    const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
    expect(git("rev-list", "--count", "HEAD")).toBe("2");
    expect(git("rev-parse", "HEAD")).toBe(two.commit);
    const list = (await h.api("GET", "/revisions")).json().revisions;
    expect(list.map((r: { commit: string }) => r.commit)).toEqual([two.commit, git("rev-parse", "HEAD~1")]);
  });

  it("ativação interrompida antes de apontar para a revisão 1 termina na subida seguinte", async () => {
    h = await prepare(PROPERTIES);
    const repos = new RevisionRepos(h.config.revisionsDir);
    const { server, machine } = await h.rows();
    vi.spyOn(db, "update").mockImplementationOnce(() => {
      throw new Error("interrupção");
    });
    await expect(ensureRevisions(db, h.config, repos, server, machine)).rejects.toThrow("interrupção");
    vi.restoreAllMocks();
    expect((await h.rows()).server.appliedRevision).toBeNull();
    await bootstrapRevisions(db, h.config, repos, h.app.log);
    expect((await h.rows()).server.appliedRevision).toBe(1);
    expect((await h.api("GET", "/revisions")).json()).toMatchObject({
      currentRevision: 1,
      appliedRevision: 1,
    });
  });

  it("pede login", async () => {
    h = await prepare(PROPERTIES);
    const anonymous = await h.app.inject({ method: "GET", url: `/api/v1/servers/${h.serverId}/revisions` });
    expect(anonymous.statusCode).toBe(401);
  });
});
