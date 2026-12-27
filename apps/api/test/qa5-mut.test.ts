// QA da rodada 5 (Revisor): dois testes para as duas mutações que a suíte do repositório não pegou.
// Rodar em apps/api/test, só no jamalia_test descartável: prepare() limpa o banco.
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { serverRevisions } from "../src/db/schema.js";
import { RevisionRepos } from "../src/revisions/git.js";
import { db, type Harness, prepare, start, stop, wings } from "./apoio-revisoes.js";

let h: Harness;
beforeAll(start);
afterAll(stop);
afterEach(async () => {
  vi.restoreAllMocks();
  if (h) await h.app.close();
});

const save = async (extra: object) => {
  const r = await h.api("PUT", "/draft", {
    minecraftVersion: "1.21.4",
    memoryMb: 2048,
    properties: { motd: "base" },
    ...extra,
  });
  expect(r.statusCode).toBe(200);
  const { baseRevision, version } = r.json();
  return { baseRevision, version };
};
const publish = async (extra: object) => h.api("POST", "/draft/publish", await save(extra));
const retry = (body: object) => h.api("POST", "/revisions/apply", body);
const applied = async () => (await h.rows()).server.appliedRevision;
const restarts = () => wings.calls.filter((c) => c.includes("restart")).length;
const revs = () =>
  db
    .select()
    .from(serverRevisions)
    .where(eq(serverRevisions.serverId, h.serverId))
    .orderBy(asc(serverRevisions.number));
const dir = () => join(h.config.revisionsDir, h.serverId);

// Mutação N11 (routes/publish.ts:292): o efeito confirmado num 409 fica gravado na revisão pendente.
it("A8 a confirmação de um 409 vale para a tentativa seguinte da mesma revisão", async () => {
  h = await prepare("motd=base\n");
  wings.state = "running";
  wings.failing.add("/sync");
  expect((await publish({ cpuPercent: 125 })).statusCode).toBe(502);
  wings.failing.clear();
  const confirmedAtPublish = (await revs()).at(-1)?.confirmedNeeds;
  wings.disk.set("server.properties", "motd=outro\n");
  const first = await retry({ revision: 2 });
  const { preview } = first.json();
  expect([first.statusCode, preview?.needs, restarts()]).toEqual([409, "restart", 0]);
  // O dono confirma reiniciar, mas a máquina recusa de novo.
  wings.failing.add("/sync");
  const failed = await retry({ revision: 2, version: preview.version });
  wings.failing.clear();
  const afterFail = [failed.statusCode, failed.json().error, restarts(), await applied()];
  const confirmedNow = (await revs()).at(-1)?.confirmedNeeds;
  // O arquivo da máquina segue diferente: o efeito continua sendo reiniciar, que o dono já confirmou.
  wings.disk.set("server.properties", "motd=outro\n");
  const before = restarts();
  const again = await retry({ revision: 2 });
  console.log(
    "QA5 N11 confirmado ao publicar:",
    confirmedAtPublish,
    "falha confirmada:",
    afterFail,
    "confirmado depois:",
    confirmedNow,
    "de novo sem version:",
    [again.statusCode, again.json().error ?? again.json().applied, restarts() - before, await applied()],
  );
  expect(failed.statusCode).toBe(502);
  expect([again.statusCode, again.json().applied, restarts() - before, await applied()]).toEqual([
    200,
    "restarted",
    1,
    2,
  ]);
});

// Mutação N18 (revisions/store.ts:97): a segunda perda seguida da pasta para com 503, sem insistir.
it("A8 a pasta some antes de cada gravação da revisão nova: para com 503 e a tentativa seguinte grava inteira", async () => {
  h = await prepare("motd=base\n");
  expect((await publish({ cpuPercent: 125 })).statusCode).toBe(201);
  const real = RevisionRepos.prototype.commit;
  let lost = 0;
  vi.spyOn(RevisionRepos.prototype, "commit").mockImplementation(async function (
    this: RevisionRepos,
    ...args
  ) {
    if (args[2].number === 3 && lost < 6) {
      rmSync(dir(), { recursive: true, force: true });
      lost++;
    }
    return real.apply(this, args);
  });
  const r = await publish({ cpuPercent: 150 });
  const numbers = (await revs()).map((row) => row.number);
  console.log("QA5 N18:", [r.statusCode, r.json().error], "pastas perdidas", lost, "revisões no banco", numbers);
  expect([r.statusCode, r.json().error, lost, numbers]).toEqual([503, "historico_indisponivel", 2, [1, 2]]);
  expect(await applied()).toBe(2);
  vi.restoreAllMocks();
  const ok = await publish({ cpuPercent: 150 });
  const rows = await revs();
  const chain = execFileSync("git", ["-C", dir(), "rev-list", "--first-parent", "--reverse", "HEAD"], {
    encoding: "utf8",
  })
    .trim()
    .split("\n");
  console.log("QA5 N18 depois:", ok.statusCode, "revisões", rows.map((row) => row.number), "commits", chain.length);
  expect([ok.statusCode, rows.map((row) => row.number)]).toEqual([201, [1, 2, 3]]);
  expect(chain).toEqual(rows.map((row) => row.commit));
});
