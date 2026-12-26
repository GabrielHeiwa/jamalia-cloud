import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { RevisionConfig } from "../src/db/schema.js";
import { serverRevisions } from "../src/db/schema.js";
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
      downgrade: false,
    });
  });

  it("pede o mais pesado do que mudou", () => {
    expect(compare(BASE, {}, { ...BASE, cpuPercent: 150 }, {}).needs).toBe("live");
    expect(compare(BASE, {}, { ...BASE, cpuPercent: 150, memoryMb: 4096 }, {}).needs).toBe("restart");
    expect(compare(BASE, {}, { ...BASE, memoryMb: 4096, paperBuild: 233 }, {}).needs).toBe("reinstall");
    // O jar ou a imagem do Java mudarem sozinhos também troca o jar.
    expect(compare(BASE, {}, { ...BASE, jarSha256: "2".repeat(64) }, {})).toEqual({
      changes: [],
      needs: "reinstall",
      downgrade: false,
    });
    expect(compare(BASE, {}, { ...BASE, image: "ghcr.io/pelican-eggs/yolks:java_25" }, {}).needs).toBe(
      "reinstall",
    );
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
    const diff = await h.api("GET", "/revisions/1/diff");
    expect(diff.statusCode).toBe(200);
    expect(diff.json()).toEqual({
      needs: "restart",
      downgrade: false,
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
});
