import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { machines, serverRevisions, servers } from "../src/db/schema.js";
import { HistoryUnavailable, RevisionRepos } from "../src/revisions/git.js";
import { db, type Harness, prepare, start, stop, wings } from "./apoio-revisoes.js";

let h: Harness;
const api = (id: string, method: "GET" | "PUT" | "POST", path: string, payload?: object) =>
  h.app.inject({
    method,
    url: `/api/v1/servers/${id}${path}`,
    cookies: h.cookies,
    ...(payload ? { payload } : {}),
  });
const publish = (id: string, seen: object) => api(id, "POST", "/draft/publish", seen);
const total = async () => (await db.select().from(servers)).reduce((sum, s) => sum + s.memoryMb, 0);
const draft = async (id: string, memoryMb: number) => {
  const saved = await api(id, "PUT", "/draft", {
    minecraftVersion: "1.21.4",
    memoryMb,
    properties: { motd: "base" },
  });
  const { baseRevision, version } = saved.json();
  return { baseRevision, version };
};

/** Dois servidores na mesma máquina de 6.144 MiB. */
async function two() {
  h = await prepare("motd=base\n");
  const { server } = await h.rows();
  await db.update(machines).set({ memoryTotalMb: 6144 });
  const [b] = await db
    .insert(servers)
    .values({ ...server, id: undefined, port: 25602, name: "Outro servidor" })
    .returning();
  if (!b) throw new Error("faltou o segundo servidor");
  return [h.serverId, b.id] as const;
}

beforeAll(start);
afterEach(async () => {
  vi.restoreAllMocks();
  await h.app.close();
});
afterAll(stop);

describe("memória da máquina reservada com trava", () => {
  it("aplicar de novo espera a trava da máquina e conta a reserva feita enquanto esperava", async () => {
    const [a, b] = await two();
    const seen = await draft(a, 4096);
    wings.failing.add("/sync");
    expect((await publish(a, seen)).statusCode).toBe(502);
    wings.failing.clear();
    // Outra reserva segura a máquina (como uma publicação no meio) e fica com a memória livre.
    const { retry } = await db.transaction(async (tx) => {
      await tx.select().from(machines).for("update");
      const retry = api(a, "POST", "/revisions/apply");
      await new Promise((resolve) => setTimeout(resolve, 300));
      await tx.update(servers).set({ memoryMb: 4096 }).where(eq(servers.id, b));
      return { retry };
    });
    const r = await retry;
    expect([r.statusCode, r.json().error]).toEqual([409, "memoria_insuficiente"]);
    expect(await total()).toBeLessThanOrEqual(6144);
  });

  it("sem o histórico, a revisão não é criada e a reserva volta", async () => {
    const [a] = await two();
    const seen = await draft(a, 4096);
    const before = await total();
    vi.spyOn(RevisionRepos.prototype, "commit").mockRejectedValueOnce(new HistoryUnavailable("teste"));
    const r = await publish(a, seen);
    expect([r.statusCode, r.json().error]).toEqual([503, "historico_indisponivel"]);
    expect(await total()).toBe(before);
    expect(await db.select().from(serverRevisions)).toHaveLength(1);
  });
});
