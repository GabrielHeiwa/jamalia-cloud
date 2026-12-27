// A pasta do histórico some no meio da reconstrução: o banco só aponta para uma cadeia inteira.
// ATENÇÃO: prepare() apaga o banco de DATABASE_URL; rode com scripts/ci-local.sh.
import { execFileSync } from "node:child_process";
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { serverRevisions } from "../src/db/schema.js";
import { HistoryUnavailable, RevisionRepos } from "../src/revisions/git.js";
import { addRevision, latestRevision, serial } from "../src/revisions/store.js";
import { db, type Harness, prepare, start, stop } from "./apoio-revisoes.js";

let h: Harness;
beforeAll(start);
afterEach(async () => {
  vi.restoreAllMocks();
  await h?.app.close();
});
afterAll(stop);

const rows = () =>
  db
    .select()
    .from(serverRevisions)
    .where(eq(serverRevisions.serverId, h.serverId))
    .orderBy(asc(serverRevisions.number));

/** Grava a revisão seguinte, com outra memória, como a publicação faz. */
async function next(memoryMb: number) {
  const repos = new RevisionRepos(h.config.revisionsDir);
  const key = h.config.secretKey ?? Buffer.alloc(0);
  return serial(h.serverId, async () => {
    const last = await latestRevision(db, h.serverId);
    if (!last) throw new Error("sem revisão 1");
    return addRevision(db, repos, key, h.serverId, {
      config: { ...last.config, memoryMb },
      secrets: {},
      authorId: null,
      authorName: "dono",
      note: null,
      restoredFrom: null,
      message: "publica o rascunho",
    });
  });
}

/** Duas revisões no banco e no git; depois a pasta some, e o commit da 2 a leva de novo `times` vezes. */
async function lose(times: number) {
  h = await prepare("motd=base\n");
  expect((await h.api("GET", "/revisions")).statusCode).toBe(200);
  await next(3072);
  const dir = join(h.config.revisionsDir, h.serverId);
  renameSync(dir, `${dir}.fora`);
  const real = RevisionRepos.prototype.commit;
  let moved = 0;
  vi.spyOn(RevisionRepos.prototype, "commit").mockImplementation(async function (
    this: RevisionRepos,
    ...args
  ) {
    if (args[2].number === 2 && moved < times) renameSync(dir, `${dir}.parcial-${moved++}`);
    return real.apply(this, args);
  });
  return dir;
}

const log = (dir: string) =>
  execFileSync("git", ["-C", dir, "rev-list", "--first-parent", "--reverse", "HEAD"], { encoding: "utf8" })
    .trim()
    .split("\n");

it("refaz a cadeia de novo se a pasta some no meio, e o banco aponta para ela inteira", async () => {
  const dir = await lose(1);
  const third = await next(4096);
  const saved = await rows();
  expect(saved.map((row) => row.number)).toEqual([1, 2, 3]);
  expect(third.number).toBe(3);
  // Um commit por revisão, na ordem, e cada linha do banco aponta para o seu.
  expect(log(dir)).toEqual(saved.map((row) => row.commit));
});

it("sem conseguir refazer a cadeia, não cria a revisão e não mexe no banco", async () => {
  const dir = await lose(9);
  const before = await rows();
  await expect(next(4096)).rejects.toBeInstanceOf(HistoryUnavailable);
  expect(await rows()).toEqual(before);
  expect(existsSync(join(dir, ".git"))).toBe(false);
});
