import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { RevisionConfig } from "../db/schema.js";
import { encode } from "./properties.js";

const run = promisify(execFile);

/** Uma revisão como ela vai para o git: sem senhas, só os nomes delas. */
export interface RevisionCommit {
  number: number;
  config: RevisionConfig;
  secretKeys: string[];
  author: string | null;
  message: string;
}

/**
 * Um repositório git por servidor, com um commit por revisão (E2-03). O banco é quem manda:
 * antes de gravar, o repositório volta para o último commit que o banco conhece, e um commit
 * que ficou para trás (a API caiu entre o git e o banco) é descartado.
 */
export class RevisionRepos {
  private readonly root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }

  private dir(serverId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(serverId)) throw new Error("id de servidor inválido");
    return join(this.root, serverId.toLowerCase());
  }

  private async git(dir: string, args: string[], author = "Jamalia Cloud") {
    const env = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: dir,
      // Sem a configuração do usuário ou da máquina: hooks, assinatura e afins ficam de fora.
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: author,
      GIT_AUTHOR_EMAIL: "painel@jamalia.invalid",
      GIT_COMMITTER_NAME: "Jamalia Cloud",
      GIT_COMMITTER_EMAIL: "painel@jamalia.invalid",
    };
    const { stdout } = await run("git", ["-C", dir, ...args], { env, timeout: 30_000 });
    return stdout.trim();
  }

  /** Grava a revisão e devolve o commit. `head` é o commit da revisão anterior no banco. */
  async commit(serverId: string, head: string | null, revision: RevisionCommit): Promise<string> {
    const dir = this.dir(serverId);
    let fresh = head === null;
    if (head) {
      try {
        await this.git(dir, ["reset", "-q", "--hard", head]);
      } catch {
        // Repositório perdido (por exemplo, volume novo): recomeça a partir desta revisão.
        fresh = true;
      }
    }
    if (fresh) {
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      await this.git(dir, ["init", "-q", "-b", "main"]);
    }
    const { properties, plugins, ...settings } = revision.config;
    const servidor = { ...settings, plugins, senhas: revision.secretKeys };
    const lines = Object.keys(properties)
      .sort()
      .map((key) => `${key}=${encode(properties[key] ?? "")}`);
    await writeFile(join(dir, "servidor.json"), `${JSON.stringify(servidor, null, 2)}\n`);
    await writeFile(join(dir, "server.properties"), lines.length ? `${lines.join("\n")}\n` : "");
    await this.git(dir, ["add", "-A"]);
    const message = `Revisão ${revision.number}: ${revision.message}`;
    await this.git(dir, ["commit", "-q", "--allow-empty", "-m", message], revision.author ?? "Jamalia Cloud");
    return this.git(dir, ["rev-parse", "HEAD"]);
  }

  /** Apaga o histórico junto com o servidor. */
  async remove(serverId: string) {
    await rm(this.dir(serverId), { recursive: true, force: true });
  }
}
