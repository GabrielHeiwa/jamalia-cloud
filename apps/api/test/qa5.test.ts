// QA da rodada 5 (Revisor). Rodar em apps/api/test, só no jamalia_test descartável: prepare() limpa o banco.
// Wings e Paper são os de mentira do apoio-revisoes.ts. PostgreSQL e git são de verdade.
import { execFileSync } from "node:child_process";
import { cpSync, rmSync } from "node:fs";
import { join } from "node:path";
import { asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { machines, serverRevisions, servers } from "../src/db/schema.js";
import { db, type Harness, prepare, start, stop, wings } from "./apoio-revisoes.js";

let h: Harness;
beforeAll(start);
afterAll(stop);
afterEach(async () => {
  vi.restoreAllMocks();
  if (h) await h.app.close();
});

const post = (id: string, path: string, payload: unknown) =>
  h.app.inject({
    method: "POST",
    url: `/api/v1/servers/${id}${path}`,
    cookies: h.cookies,
    payload: payload as object,
  });
const save = async (id: string, memoryMb: number, extra: object = {}) => {
  const r = await h.app.inject({
    method: "PUT",
    url: `/api/v1/servers/${id}/draft`,
    cookies: h.cookies,
    payload: { minecraftVersion: "1.21.4", memoryMb, properties: { motd: "base" }, ...extra },
  });
  expect(r.statusCode).toBe(200);
  const { baseRevision, version } = r.json();
  return { baseRevision, version };
};
const publish = (id: string, d: object) => post(id, "/draft/publish", d);
const retry = (body: unknown, id = h.serverId) => post(id, "/revisions/apply", body);
/** Publica com a máquina recusando o /sync: a revisão fica criada e pendente. */
const pending = async (extra: object, memoryMb = 2048, id = h.serverId) => {
  wings.failing.add("/sync");
  const r = await publish(id, await save(id, memoryMb, extra));
  wings.failing.clear();
  expect(r.statusCode).toBe(502);
};
const total = async () => (await db.select().from(servers)).reduce((s, r) => s + r.memoryMb, 0);
const reserved = async () => {
  const { machine } = await h.rows();
  const r = await h.app.inject({ method: "GET", url: `/api/v1/machines/${machine.id}`, cookies: h.cookies });
  return r.json().memoryReservedMb as number;
};
const setup = async (capacity: number) => {
  h = await prepare("motd=base\n");
  const { server } = await h.rows();
  await db.update(machines).set({ memoryTotalMb: capacity });
  const [other] = await db
    .insert(servers)
    .values({ ...server, id: undefined, port: 25602, name: "B" })
    .returning();
  if (!other) throw new Error("B");
  return [h.serverId, other.id] as const;
};
const row = async (id = h.serverId) => (await db.select().from(servers).where(eq(servers.id, id)))[0];
const applied = async (id = h.serverId) => (await row(id))?.appliedRevision;
const revs = (id = h.serverId) =>
  db.select().from(serverRevisions).where(eq(serverRevisions.serverId, id)).orderBy(asc(serverRevisions.number));
const restarts = () => wings.calls.filter((c) => c.includes("restart")).length;
const powers = () => wings.calls.filter((c) => c.startsWith("POST /power"));
// Sem contar o backup do mundo antes de publicar (comandos de salvar e a cópia).
const sent = () => wings.calls.filter((c) => /^POST (?!\/commands|\/backup)/.test(c)).length;
const dir = () => join(h.config.revisionsDir, h.serverId);
const gitChain = (commit: string) =>
  execFileSync("git", ["-C", dir(), "rev-list", "--first-parent", "--reverse", commit], { encoding: "utf8" })
    .trim()
    .split("\n");
const brief = (r: { statusCode: number; json: () => Record<string, unknown> }) => {
  const j = r.json();
  return [r.statusCode, j.error ?? j.applied, (j.revision as { number?: number } | undefined)?.number];
};

it("P1 corpo sem `revision` e pendência mais nova: a resposta traz o número aplicado de verdade", async () => {
  h = await prepare("motd=base\n");
  await pending({ cpuPercent: 125 });
  await pending({ cpuPercent: 150 });
  const r = await retry({});
  console.log("QA5 P1 corpo vazio com 2 e 3 pendentes:", brief(r), "aplicada no banco", await applied());
  if (r.statusCode === 200) expect(r.json().revision.number).toBe(await applied());
  else expect(await applied()).toBe(1);
});

it("P1 e B7 valor ruim em `revision` nunca aplica nem derruba a API", async () => {
  h = await prepare("motd=base\n");
  await pending({ cpuPercent: 125 });
  await pending({ cpuPercent: 150 });
  const seen: unknown[] = [];
  const bad = [0, -1, 2.5, "2", "abc", null, 99, [2], { n: 3 }, 2, 1];
  for (const revision of bad) {
    const r = await retry({ revision });
    seen.push([JSON.stringify(revision), r.statusCode, r.json().error]);
    expect([400, 409]).toContain(r.statusCode);
    expect(await applied()).toBe(1);
  }
  for (const body of [{ revision: 3, version: 5 }, { revision: 3, version: "" }, { revision: 3, version: "x".repeat(5000) }]) {
    const r = await retry(body);
    seen.push([JSON.stringify(body).slice(0, 40), r.statusCode, r.json().error]);
    expect([400, 409]).toContain(r.statusCode);
    expect(await applied()).toBe(1);
  }
  const ok = await retry({ revision: 3 });
  console.log("QA5 P1 valores ruins:", JSON.stringify(seen), "certo:", brief(ok), "aplicada", await applied());
  expect([ok.statusCode, ok.json().revision.number, await applied()]).toEqual([200, 3, 3]);
});

it("P1 e B5 dois 'aplicar de novo' iguais ao mesmo tempo: um aplica, o outro não repete o reinício", async () => {
  h = await prepare("motd=base\n");
  wings.state = "running";
  await pending({}, 3072);
  wings.calls = [];
  const rs = await Promise.all([retry({ revision: 2 }), retry({ revision: 2 })]);
  const codes = rs.map((r) => r.statusCode).sort();
  console.log("QA5 P1 simultâneos:", rs.map(brief), "pedidos de energia", powers(), "aplicada", await applied());
  expect(codes).toEqual([200, 409]);
  expect(restarts()).toBe(1);
  expect(await applied()).toBe(2);
});

it("P1 e P4 o arquivo muda entre a leitura e a aplicação de 'aplicar de novo': nada reinicia", async () => {
  h = await prepare("motd=base\n");
  wings.state = "running";
  await pending({ cpuPercent: 125 });
  const real = globalThis.fetch;
  let reads = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const response = await real(input, init);
    if (String(input).includes("/files/contents") && ++reads === 1) wings.disk.set("server.properties", "motd=outro\n");
    return response;
  });
  wings.calls = [];
  const r = await retry({ revision: 2 });
  console.log("QA5 P1 arquivo mudou no meio:", brief(r), "leituras", reads, "reinícios", restarts(), "POST", sent(),
    "disco", JSON.stringify(wings.disk.get("server.properties")), "aplicada", await applied());
  expect(r.statusCode).toBeGreaterThanOrEqual(400);
  expect([restarts(), wings.disk.get("server.properties"), await applied()]).toEqual([0, "motd=outro\n", 1]);
});

it("P1 pendência de antes da migração 0006 (sem efeito confirmado) não aplica sem confirmação nova", async () => {
  h = await prepare("motd=base\n");
  wings.state = "running";
  await pending({}, 3072);
  await db.update(serverRevisions).set({ confirmedNeeds: null }).where(eq(serverRevisions.serverId, h.serverId));
  wings.calls = [];
  const first = await retry({ revision: 2 });
  const afterFirst = [restarts(), await applied()];
  const second =
    first.statusCode === 409 ? await retry({ revision: 2, version: first.json().preview?.version }) : first;
  console.log("QA5 P1 pendência sem efeito confirmado:", brief(first), first.json().preview?.needs, afterFirst,
    "com a version da prévia:", brief(second), "reinícios", restarts(), "aplicada", await applied());
  expect([first.statusCode, ...afterFirst]).toEqual([409, 0, 1]);
  expect([second.statusCode, restarts(), await applied()]).toEqual([200, 1, 2]);
});

it("P2 redução que falhou segue reservada; depois de aplicar de novo a sobra é liberada", async () => {
  const [a, b] = await setup(4096);
  await pending({}, 1024, a);
  const r1 = await reserved();
  const blocked = await publish(b, await save(b, 3072));
  const ok = await retry({ revision: 2 }, a);
  const r2 = await reserved();
  const now = await publish(b, await save(b, 3072));
  console.log("QA5 P2 redução pendente: reservado", r1, "B pede 3072:", brief(blocked), "A aplica de novo:", brief(ok),
    "reservado", r2, "B de novo:", brief(now), "soma", await total(), "reservado", await reserved(), "capacidade 4096");
  expect([r1, blocked.statusCode, blocked.json().error]).toEqual([4096, 409, "memoria_insuficiente"]);
  expect([ok.statusCode, r2]).toEqual([200, 3072]);
  expect([now.statusCode, await total(), await reserved()]).toEqual([201, 4096, 4096]);
});

it("P2 e B11 aplicar de novo com `version` também confere a memória livre de agora", async () => {
  const [a, b] = await setup(6144);
  await pending({}, 4096, a);
  expect((await publish(b, await save(b, 4096))).statusCode).toBe(201);
  const first = await retry({ revision: 2, version: "antiga" }, a);
  const version = first.json().preview?.version;
  wings.calls = [];
  const second = await retry({ revision: 2, version }, a);
  console.log("QA5 B11 com version: 1ª", brief(first), "2ª", brief(second), "POST", sent(), "soma", await total(),
    "reservado", await reserved(), "aplicada A", await applied(a));
  expect([first.statusCode, first.json().error]).toEqual([409, "previa_desatualizada"]);
  expect([second.statusCode, second.json().error, sent(), await total(), await applied(a)]).toEqual([
    409,
    "memoria_insuficiente",
    0,
    6144,
    1,
  ]);
  expect(await reserved()).toBeLessThanOrEqual(6144);
});

it("P2 e B11 aumento com troca de jar que falha devolve a reserva e não passa da capacidade", async () => {
  const [a, b] = await setup(4096);
  expect((await publish(b, await save(b, 1024))).statusCode).toBe(201);
  const up = await publish(a, await save(a, 3072, { minecraftVersion: "26.1" }));
  const during = [up.statusCode, up.json().applied, await reserved()];
  const early = await publish(b, await save(b, 2048));
  const ack = await h.remote("POST", `/servers/${a}/install`, { successful: false, reinstall: true });
  const mid = [(await row(a))?.memoryMb, (await row(a))?.state, await reserved(), await applied(a)];
  const bUp = await publish(b, await save(b, 2048));
  wings.calls = [];
  const again = await retry({ revision: 2 }, a);
  console.log("QA5 P2 reinstalação com aumento:", during, "B cedo", brief(early), "aviso de falha", ack.statusCode,
    "A depois [RAM, estado, reservado, aplicada]", mid, "B sobe", brief(bUp), "A aplica de novo", brief(again),
    "POST", sent(), "soma", await total(), "reservado", await reserved(), "capacidade 4096");
  expect(during).toEqual([201, "reinstalling", 4096]);
  expect([early.statusCode, early.json().error]).toEqual([409, "memoria_insuficiente"]);
  expect(mid).toEqual([2048, "offline", 3072, 1]);
  expect(bUp.statusCode).toBe(201);
  expect([again.statusCode, again.json().error, sent()]).toEqual([409, "memoria_insuficiente", 0]);
  expect(await reserved()).toBeLessThanOrEqual(4096);
});

async function threeThenBreak(breakGit: () => void) {
  h = await prepare("motd=base\n");
  const id = h.serverId;
  expect((await publish(id, await save(id, 2048, { cpuPercent: 125 }))).statusCode).toBe(201);
  cpSync(dir(), `${dir()}.copia`, { recursive: true });
  expect((await publish(id, await save(id, 2048, { cpuPercent: 150 }))).statusCode).toBe(201);
  breakGit();
  const tries: unknown[][] = [];
  for (const cpu of [175, 200]) {
    const r = await publish(id, await save(id, 2048, { cpuPercent: cpu }));
    const rows = await revs();
    const last = rows.at(-1);
    let whole: boolean | null = null;
    if (r.statusCode === 201 && last) {
      whole = JSON.stringify(gitChain(last.commit)) === JSON.stringify(rows.map((x) => x.commit));
    }
    tries.push([r.statusCode, r.json().error ?? r.json().applied, rows.length, whole]);
  }
  return tries;
}

it("P3 git mais antigo que o banco (volume restaurado de cópia): 201 só com a cadeia inteira, senão 503", async () => {
  const tries = await threeThenBreak(() => {
    rmSync(dir(), { recursive: true, force: true });
    cpSync(`${dir()}.copia`, dir(), { recursive: true });
  });
  console.log("QA5 P3 git com 2 commits e banco com 3, duas publicações [HTTP, erro/efeito, revisões no banco, cadeia inteira]:",
    JSON.stringify(tries));
  for (const [status, , , whole] of tries) expect(status === 201 ? whole === true : status === 503).toBe(true);
});

it("P3 pasta do git trocada por outro repositório: 201 só com a cadeia inteira, senão 503", async () => {
  const tries = await threeThenBreak(() => {
    rmSync(dir(), { recursive: true, force: true });
    execFileSync("git", ["init", "-q", "-b", "main", dir()]);
    execFileSync("git", ["-C", dir(), "-c", "user.name=x", "-c", "user.email=x@x.invalid", "commit", "-q",
      "--allow-empty", "-m", "intruso"]);
  });
  console.log("QA5 P3 git trocado por outro, duas publicações [HTTP, erro/efeito, revisões no banco, cadeia inteira]:",
    JSON.stringify(tries));
  for (const [status, , , whole] of tries) expect(status === 201 ? whole === true : status === 503).toBe(true);
});

it("P4 leitura que falha na hora de aplicar (segunda leitura): não reinicia, não diz sucesso, e dá para repetir", async () => {
  h = await prepare("motd=base\n");
  wings.state = "running";
  const d = await save(h.serverId, 2048, { cpuPercent: 125 });
  const real = globalThis.fetch;
  let reads = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
    String(input).includes("/files/contents") && ++reads === 2
      ? Promise.resolve(new Response(null, { status: 503 }))
      : real(input, init),
  );
  wings.calls = [];
  const r = await publish(h.serverId, d);
  const after = [restarts(), sent(), await applied(), (await revs()).length, (await row())?.cpuPercent];
  vi.restoreAllMocks();
  const again = await retry({ revision: 2 });
  console.log("QA5 P4 2ª leitura falha:", brief(r), "leituras", reads, "[reinícios, POST, aplicada, revisões, CPU]", after,
    "aplicar de novo:", brief(again), "aplicada", await applied());
  expect(r.statusCode).toBeGreaterThanOrEqual(400);
  expect(after.slice(0, 3)).toEqual([0, 0, 1]);
  if ((await revs()).length === 2) expect([again.statusCode, await applied()]).toEqual([200, 2]);
});

it("P4 arquivo apagado na máquina depois da prévia: não reinicia sem nova confirmação", async () => {
  h = await prepare("motd=base\n");
  wings.state = "running";
  const d = await save(h.serverId, 2048, { cpuPercent: 125 });
  wings.disk.delete("server.properties");
  wings.calls = [];
  const r = await publish(h.serverId, d);
  console.log("QA5 P4 arquivo apagado:", brief(r), r.json().preview?.needs, "reinícios", restarts(), "POST", sent(),
    "revisões", (await revs()).length, "aplicada", await applied());
  expect(restarts()).toBe(0);
  expect([409, 502]).toContain(r.statusCode);
  expect([(await revs()).length, await applied()]).toEqual([1, 1]);
});

it("C3 aplicar de novo sem sessão responde 401 e não aplica", async () => {
  h = await prepare("motd=base\n");
  await pending({ cpuPercent: 125 });
  const r = await h.app.inject({
    method: "POST",
    url: `/api/v1/servers/${h.serverId}/revisions/apply`,
    payload: { revision: 2 },
  });
  expect([r.statusCode, await applied()]).toEqual([401, 1]);
});
