// Só em jamalia_test descartável. prepare apaga as tabelas. O teste observa os commits reais do repositório temporário.
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { join } from "node:path";
import { renameSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { RevisionRepos } from "../src/revisions/git.js";
import { type Harness, prepare, start, stop, db } from "./apoio-revisoes.js";
import { addRevision, latestRevision, serial } from "../src/revisions/store.js";
let h: Harness;
beforeAll(start);
afterEach(async () => {
  vi.restoreAllMocks();
  await h?.app.close();
});
afterAll(stop);

it("A8 restitui a revisão anterior antes de gravar a nova em um volume vazio", async () => {
  h = await prepare("motd=base\n");
  expect((await h.api("GET", "/revisions")).statusCode).toBe(200);
  const dir = join(h.config.revisionsDir, h.serverId);
  renameSync(dir,dir+".fora");
  const original = RevisionRepos.prototype.commit;
  const writes: number[] = [];
  vi.spyOn(RevisionRepos.prototype, "commit").mockImplementation(async function (
    this: RevisionRepos,
    ...args
  ) {
    const result = await original.apply(this,args);
    writes.push(args[2].number);
    return result;
  });
  const first = await latestRevision(db,h.serverId);
  if (!first || !h.config.secretKey) throw new Error("Pré-condição ausente");
  const key = h.config.secretKey;
  await serial(h.serverId,()=>addRevision(db,new RevisionRepos(h.config.revisionsDir),key,h.serverId,{
    config:{...first.config,memoryMb:4096}, secrets:{}, authorId:null, authorName:"QA",
    note:null, restoredFrom:null, message:"publica o rascunho"
  }));
  const count = execFileSync("git",["-C",dir,"rev-list","--count","HEAD"],{encoding:"utf8"}).trim();
  console.log("QA A8 ordem de escrita",writes,"commits finais",count);
  expect(count).toBe("2");
  expect(writes).toEqual([1,2]);
});
