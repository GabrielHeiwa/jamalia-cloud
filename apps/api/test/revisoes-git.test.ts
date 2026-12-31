import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { RevisionConfig } from "../src/db/schema.js";
import { HistoryUnavailable, type RevisionCommit, RevisionRepos } from "../src/revisions/git.js";
import { encode, parseProperties, splitProperties } from "../src/revisions/properties.js";

describe("server.properties", () => {
  it("lê o formato do Java: comentários, separadores, escapes e chave repetida", () => {
    const text =
      "#comentário\r\n! outro\nmotd=Ol\\u00e1\\: mundo\nlevel-name: mundo\npvp false\nvazio=\n" +
      "  difficulty = hard\nmotd=de novo\n";
    expect(parseProperties(text)).toEqual({
      motd: "de novo",
      "level-name": "mundo",
      pvp: "false",
      vazio: "",
      difficulty: "hard",
    });
    expect(parseProperties("motd=Ol\\u00e1\\: mundo").motd).toBe("Olá: mundo");
  });

  it("escreve valores que voltam iguais na leitura", () => {
    for (const value of [" começa com espaço", "barra \\ no meio", "duas\nlinhas", "a=b:c"]) {
      expect(parseProperties(`chave=${encode(value)}`).chave).toBe(value);
    }
  });

  it("junta o valor que segue na linha seguinte e não come o começo do valor", () => {
    expect(parseProperties("motd=uma\\\n   linha\n")).toEqual({ motd: "umalinha" });
    expect(parseProperties("motd   hello\n")).toEqual({ motd: "hello" });
    expect(parseProperties("# fim\\\nmotd = a\\\\\nx=1\n")).toEqual({ motd: "a\\", x: "1" });
    expect(splitProperties("rcon.password=parte\\\n  final\nmotd=oi\n")).toEqual({
      properties: { motd: "oi" },
      secrets: { "rcon.password": "partefinal" },
    });
  });

  it("separa senhas e deixa de fora as chaves que o painel controla", () => {
    const text =
      "server-port=25601\nserver-ip=\nquery.port=25601\nwhite-list=true\nmotd=Oi\n" +
      "rcon.password=segredo\nmanagement-server-secret=outro\nenable-rcon=true\n";
    expect(splitProperties(text)).toEqual({
      properties: { motd: "Oi", "enable-rcon": "true" },
      secrets: { "rcon.password": "segredo", "management-server-secret": "outro" },
    });
  });
});

const SERVER = "6f1c2a4e-1b2d-4c3e-9f00-0a1b2c3d4e5f";
const config = (memoryMb: number, motd: string): RevisionConfig => ({
  minecraftVersion: "1.21.4",
  paperBuild: 232,
  jarUrl: "https://fill-data.papermc.io/v1/objects/x/paper-1.21.4-232.jar",
  jarSha256: "0".repeat(64),
  image: "ghcr.io/pelican-eggs/yolks:java_21",
  memoryMb,
  cpuPercent: null,
  diskMb: null,
  properties: { motd, difficulty: "normal" },
  plugins: [],
});
const revision = (number: number, memoryMb: number, motd = "Oi"): RevisionCommit => ({
  number,
  config: config(memoryMb, motd),
  secretKeys: ["rcon.password"],
  author: number === 1 ? null : "dono",
  message: `memória ${memoryMb}`,
});

const roots: string[] = [];
afterEach(() => vi.restoreAllMocks());
afterAll(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));

async function makeRepos() {
  const root = await mkdtemp(join(tmpdir(), "revisoes-git-"));
  roots.push(root);
  const dir = join(root, SERVER);
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  return { repos: new RevisionRepos(root), dir, git };
}

describe("git das revisões", () => {
  it("faz um commit por revisão, com os nomes das senhas e sem os valores", async () => {
    const { repos, dir, git } = await makeRepos();
    const first = await repos.commit(SERVER, null, revision(1, 2048));
    const second = await repos.commit(SERVER, first, revision(2, 4096, "Novo"));
    expect(git("rev-parse", "HEAD")).toBe(second);
    expect(git("log", "--format=%s|%an|%cn")).toBe(
      "Revisão 2: memória 4096|dono|Jamalia Cloud\nRevisão 1: memória 2048|Jamalia Cloud|Jamalia Cloud",
    );
    expect(await readFile(join(dir, "server.properties"), "utf8")).toBe("difficulty=normal\nmotd=Novo\n");
    expect(JSON.parse(await readFile(join(dir, "servidor.json"), "utf8"))).toEqual({
      minecraftVersion: "1.21.4",
      paperBuild: 232,
      jarUrl: "https://fill-data.papermc.io/v1/objects/x/paper-1.21.4-232.jar",
      jarSha256: "0".repeat(64),
      image: "ghcr.io/pelican-eggs/yolks:java_21",
      memoryMb: 4096,
      cpuPercent: null,
      diskMb: null,
      plugins: [],
      senhas: ["rcon.password"],
    });
    expect(git("diff", "--stat", first, second)).toContain("2 files changed");
  });

  it("segue o banco: descarta o commit que ficou para trás e recomeça se o repositório sumiu", async () => {
    const { repos, dir, git } = await makeRepos();
    const first = await repos.commit(SERVER, null, revision(1, 2048));
    await repos.commit(SERVER, first, revision(2, 4096));
    // A API caiu depois do commit 2 e antes do banco: a próxima revisão 2 parte do commit 1.
    const again = await repos.commit(SERVER, first, revision(2, 3072));
    expect(git("log", "--format=%s")).toBe("Revisão 2: memória 3072\nRevisão 1: memória 2048");
    await repos.remove(SERVER);
    expect(existsSync(dir)).toBe(false);
    await repos.commit(SERVER, again, revision(3, 2048));
    expect(git("log", "--format=%s")).toBe("Revisão 3: memória 2048");
  });

  it("falha passageira no git não apaga o histórico nem grava a revisão", async () => {
    const { repos, git } = await makeRepos();
    const first = await repos.commit(SERVER, null, revision(1, 2048));
    const proto = RevisionRepos.prototype as unknown as {
      git: (dir: string, args: string[]) => Promise<string>;
    };
    vi.spyOn(proto, "git").mockRejectedValueOnce(new Error("ocupado"));
    await expect(repos.commit(SERVER, first, revision(2, 4096))).rejects.toThrow(HistoryUnavailable);
    vi.restoreAllMocks();
    expect(git("log", "--format=%s")).toBe("Revisão 1: memória 2048");
    const second = await repos.commit(SERVER, first, revision(2, 4096));
    await repos.commit(SERVER, second, revision(3, 3072));
    await repos.undo(SERVER, second);
    expect(git("log", "--format=%s")).toBe("Revisão 2: memória 4096\nRevisão 1: memória 2048");
  });

  it("falha depois do commit desfaz o commit, e a nova tentativa grava um só", async () => {
    const { repos, git } = await makeRepos();
    const first = await repos.commit(SERVER, null, revision(1, 2048));
    const proto = RevisionRepos.prototype as unknown as {
      git: (dir: string, args: string[]) => Promise<string>;
    };
    const real = proto.git;
    vi.spyOn(proto, "git").mockImplementation(async function (this: unknown, ...args) {
      if (args[1][0] === "rev-parse") throw new Error("ocupado");
      return real.apply(this, args);
    });
    await expect(repos.commit(SERVER, first, revision(2, 4096))).rejects.toThrow(HistoryUnavailable);
    vi.restoreAllMocks();
    expect(git("log", "--format=%s")).toBe("Revisão 1: memória 2048");
    await repos.commit(SERVER, first, revision(2, 4096));
    expect(git("rev-list", "--count", "HEAD")).toBe("2");
  });

  it("recusa um id que não é de servidor", async () => {
    const { repos } = await makeRepos();
    await expect(repos.commit("../fora", null, revision(1, 2048))).rejects.toThrow("id de servidor inválido");
  });
});
