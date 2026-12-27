import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { RevisionConfig } from "../src/db/schema.js";
import { serverRevisions, servers } from "../src/db/schema.js";
import { compare, compareVersions } from "../src/revisions/compare.js";
import { RevisionRepos } from "../src/revisions/git.js";
import { addRevision, latestRevision, serial } from "../src/revisions/store.js";
import { db, type Harness, prepare, start, stop } from "./apoio-revisoes.js";

const BASE: RevisionConfig = {
  minecraftVersion: "1.21.4",
  paperBuild: 232,
  jarUrl: "https://fill-data.papermc.io/v1/objects/a/paper-1.21.4-232.jar",
  jarSha256: "1".repeat(64),
  image: "ghcr.io/pelican-eggs/yolks:java_21",
  memoryMb: 2048,
  cpuPercent: null,
  diskMb: null,
  properties: { motd: "Oi", difficulty: "normal" },
  plugins: [],
};

describe("comparar configurações", () => {
  it("sem mudança não pede nada", () => {
    expect(compare(BASE, { "rcon.password": "a" }, { ...BASE }, { "rcon.password": "a" })).toEqual({
      changes: [],
      needs: "nothing",
      reasons: [],
      downgrade: false,
    });
  });

  it("pede o mais pesado do que mudou", () => {
    expect(compare(BASE, {}, { ...BASE, cpuPercent: 150 }, {}).needs).toBe("live");
    expect(compare(BASE, {}, { ...BASE, cpuPercent: 150, memoryMb: 4096 }, {}).needs).toBe("restart");
    expect(compare(BASE, {}, { ...BASE, memoryMb: 4096, paperBuild: 233 }, {}).needs).toBe("reinstall");
    // O jar ou a imagem do Java mudarem sozinhos também troca o jar, e a prévia diz o porquê.
    const jar = compare(BASE, {}, { ...BASE, jarSha256: "2".repeat(64) }, {});
    expect(jar).toEqual({
      changes: [],
      needs: "reinstall",
      reasons: [expect.stringContaining("mesmo sem mudar a versão")],
      downgrade: false,
    });
    const image = compare(BASE, {}, { ...BASE, image: "ghcr.io/pelican-eggs/yolks:java_25" }, {});
    expect(image.needs).toBe("reinstall");
    expect(image.reasons).toEqual(jar.reasons);
    // O motivo não expõe a imagem, o endereço nem o hash do jar.
    expect(JSON.stringify([jar, image])).not.toMatch(/ghcr|yolks|java_|https?:|1111|2222|sha/i);
  });

  it("explica a reinstalação pela versão ou pelo build", () => {
    expect(compare(BASE, {}, { ...BASE, minecraftVersion: "1.21.5", paperBuild: 1 }, {}).reasons).toEqual([
      "A versão do Minecraft muda de 1.21.4 para 1.21.5: o servidor desliga, troca o programa e liga de novo. O mundo fica.",
    ]);
    expect(compare(BASE, {}, { ...BASE, paperBuild: 233 }, {}).reasons).toEqual([
      "O build do Paper muda de 232 para 233: o servidor desliga, troca o programa e liga de novo. O mundo fica.",
    ]);
  });

  it("lista chaves em ordem e senhas só pelo nome", () => {
    const result = compare(
      BASE,
      { "rcon.password": "velha", "management-server-secret": "x" },
      {
        ...BASE,
        properties: { motd: "Novo", pvp: "false" },
        plugins: [{ name: "LuckPerms", version: "5.4" }],
      },
      { "rcon.password": "nova" },
    );
    expect(result).toEqual({
      needs: "restart",
      reasons: [],
      downgrade: false,
      changes: [
        { kind: "setting", key: "plugins", change: "changed" },
        { kind: "property", key: "difficulty", change: "removed", from: "normal" },
        { kind: "property", key: "motd", change: "changed", from: "Oi", to: "Novo" },
        { kind: "property", key: "pvp", change: "added", to: "false" },
        { kind: "secret", key: "management-server-secret", change: "removed" },
        { kind: "secret", key: "rcon.password", change: "changed" },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/velha|nova"/);
  });

  it("ordena versões pelos números e marca a volta para uma mais antiga", () => {
    expect(["26.1", "1.20.6", "1.21", "1.21.4", "1.9"].sort(compareVersions)).toEqual([
      "1.9",
      "1.20.6",
      "1.21",
      "1.21.4",
      "26.1",
    ]);
    expect(compareVersions("1.21", "1.21.0")).toBe(0);
    expect(compare(BASE, {}, { ...BASE, minecraftVersion: "1.20.6" }, {}).downgrade).toBe(true);
    expect(compare(BASE, {}, { ...BASE, minecraftVersion: "26.1" }, {}).downgrade).toBe(false);
  });
});

const PROPERTIES = "motd=Servidor dos amigos\nserver-port=25601\nrcon.password=segredo-do-rcon\n";
let h: Harness;

describe("diferenças de uma revisão (E2-04)", () => {
  beforeAll(start);
  afterEach(async () => {
    await h.app.close();
  });
  afterAll(stop);

  it("mostra o que muda da revisão atual para a escolhida, sem o valor das senhas", async () => {
    h = await prepare(PROPERTIES);
    await h.api("GET", "/revisions");
    const repos = new RevisionRepos(h.config.revisionsDir);
    const key = h.config.secretKey ?? Buffer.alloc(0);
    await serial(h.serverId, async () => {
      const first = await latestRevision(db, h.serverId);
      if (!first) throw new Error("sem revisão 1");
      await addRevision(db, repos, key, h.serverId, {
        config: { ...first.config, memoryMb: 4096, properties: { motd: "Outro" } },
        secrets: {},
        authorId: null,
        authorName: "dono",
        note: null,
        restoredFrom: null,
        message: "teste",
      });
    });
    // A revisão 2 foi publicada e chegou ao servidor.
    await db.update(servers).set({ appliedRevision: 2 }).where(eq(servers.id, h.serverId));
    const diff = await h.api("GET", "/revisions/1/diff");
    expect(diff.statusCode).toBe(200);
    expect(diff.json()).toEqual({
      needs: "restart",
      reasons: [],
      downgrade: false,
      version: expect.any(String),
      changes: [
        { kind: "setting", key: "memoryMb", change: "changed", from: 4096, to: 2048 },
        { kind: "property", key: "motd", change: "changed", from: "Outro", to: "Servidor dos amigos" },
        { kind: "secret", key: "rcon.password", change: "added" },
      ],
    });
    expect(diff.body).not.toContain("segredo-do-rcon");
    expect((await h.api("GET", "/revisions/2/diff")).json()).toMatchObject({ changes: [], needs: "nothing" });
    expect((await h.api("GET", "/revisions/9/diff")).statusCode).toBe(404);
    // Ver as diferenças não cria revisão.
    expect((await db.select().from(serverRevisions)).length).toBe(2);
  });

  it("depois de uma publicação que não chegou ao servidor, o efeito inclui o pendente", async () => {
    h = await prepare("motd=Oi\nrcon.password=parte\\\n    MARCA-FINAL\n");
    await h.api("GET", "/revisions");
    const repos = new RevisionRepos(h.config.revisionsDir);
    const key = h.config.secretKey ?? Buffer.alloc(0);
    // A revisão 2 trocou a memória, mas a publicação falhou: o servidor segue na revisão 1.
    await serial(h.serverId, async () => {
      const first = await latestRevision(db, h.serverId);
      if (!first) throw new Error("sem revisão 1");
      await addRevision(db, repos, key, h.serverId, {
        config: { ...first.config, memoryMb: 4096, properties: { motd: "Oi" } },
        secrets: { "rcon.password": "parteMARCA-FINAL" },
        authorId: null,
        authorName: "dono",
        note: null,
        restoredFrom: null,
        message: "teste",
      });
    });
    await db.update(servers).set({ appliedRevision: 2 }).where(eq(servers.id, h.serverId));
    const before = (await h.api("GET", "/revisions/2/diff")).json();
    expect(before).toMatchObject({ changes: [], needs: "nothing", reasons: [] });
    await db.update(servers).set({ appliedRevision: 1 }).where(eq(servers.id, h.serverId));
    const diff = await h.api("GET", "/revisions/2/diff");
    expect(diff.json()).toMatchObject({
      changes: [],
      needs: "restart",
      reasons: [
        "O servidor ainda está na revisão 1: a revisão 2 não chegou a ele, e o que ficou pendente entra junto.",
      ],
    });
    // A prévia muda de versão quando o servidor muda de revisão aplicada.
    expect(diff.json().version).not.toBe(before.version);
    expect((await h.api("GET", "/revisions/2/diff")).json().version).toBe(diff.json().version);
    // Voltar para a revisão 1 já aplicada: a lista mostra a memória, sem pedaço da senha.
    const back = await h.api("GET", "/revisions/1/diff");
    expect(back.json()).toMatchObject({
      needs: "restart",
      changes: [{ kind: "setting", key: "memoryMb", change: "changed", from: 4096, to: 2048 }],
    });
    expect(back.body + diff.body).not.toContain("MARCA");
  });
});
