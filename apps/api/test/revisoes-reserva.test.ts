import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { machines, servers } from "../src/db/schema.js";
import { db, type Harness, prepare, start, stop } from "./apoio-revisoes.js";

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
const draft = async (id: string, memoryMb: number, minecraftVersion = "1.21.4") => {
  const saved = await api(id, "PUT", "/draft", { minecraftVersion, memoryMb, properties: { motd: "base" } });
  expect(saved.statusCode).toBe(200);
  const { baseRevision, version } = saved.json();
  return { baseRevision, version };
};
const create = (machineId: string, name: string, port: number, memoryMb: number) =>
  h.app.inject({
    method: "POST",
    url: "/api/v1/servers",
    cookies: h.cookies,
    payload: { name, machineId, memoryMb, port, minecraftVersion: "1.21.4", eulaAccepted: false },
  });

/** Dois servidores de 2.048 MiB numa máquina de 4.096: não sobra nada. */
async function full() {
  h = await prepare("motd=base\n");
  const { server, machine } = await h.rows();
  await db.update(machines).set({ memoryTotalMb: 4096 });
  const [b] = await db
    .insert(servers)
    .values({ ...server, id: undefined, port: 25602, name: "Outro servidor" })
    .returning();
  if (!b) throw new Error("faltou o segundo servidor");
  return { a: h.serverId, b: b.id, machineId: machine.id };
}
const reservedOnMachine = async (machineId: string) =>
  (await h.app.inject({ method: "GET", url: `/api/v1/machines/${machineId}`, cookies: h.cookies })).json()
    .memoryReservedMb;

beforeAll(start);
afterEach(async () => {
  vi.restoreAllMocks();
  await h.app.close();
});
afterAll(stop);

describe("a memória de antes segue reservada até a revisão nova chegar", () => {
  it("enquanto a redução é enviada, a sobra não vai para outro servidor e a máquina mostra a reserva", async () => {
    const { a, b, machineId } = await full();
    const smaller = await draft(a, 1024);
    const bigger = await draft(b, 3072);
    const real = globalThis.fetch;
    let during: { reserved: number; other: number } | undefined;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (!during && String(input).includes(`${a}/sync`)) {
        const reserved = await reservedOnMachine(machineId);
        during = { reserved, other: (await publish(b, bigger)).statusCode };
        return new Response(null, { status: 503 });
      }
      return real(input, init);
    });
    expect((await publish(a, smaller)).statusCode).toBe(502);
    expect(during).toEqual({ reserved: 4096, other: 409 });
    expect([(await h.rows()).server.memoryMb, await total()]).toEqual([2048, 4096]);
  });

  it("na troca do jar, a memória só sai quando a instalação termina bem", async () => {
    const { a, b } = await full();
    const sent = await publish(a, await draft(a, 1024, "26.1"));
    expect(sent.json().applied).toBe("reinstalling");
    const early = await publish(b, await draft(b, 3072));
    expect([early.statusCode, early.json().error]).toEqual([409, "memoria_insuficiente"]);
    const ack = await h.remote("POST", `/servers/${a}/install`, { successful: true, reinstall: true });
    expect(ack.statusCode).toBeLessThan(300);
    const later = await publish(b, await draft(b, 3072));
    expect(later.statusCode).toBe(201);
    expect(await total()).toBe(4096);
  });
});

describe("criar um servidor usa a mesma trava da máquina", () => {
  it("duas criações ao mesmo tempo não ficam com a mesma memória livre", async () => {
    h = await prepare("motd=base\n");
    const { machine } = await h.rows();
    await db.update(machines).set({ memoryTotalMb: 4096 });
    const real = globalThis.fetch;
    let inner = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      // A segunda criação termina enquanto a primeira espera o Paper.
      if (!inner && String(input).includes("/v3/projects/paper/versions")) {
        inner = -1;
        inner = (await create(machine.id, "Segundo", 25603, 1536)).statusCode;
      }
      return real(input, init);
    });
    const first = await create(machine.id, "Primeiro", 25602, 1536);
    expect(inner).toBe(202);
    expect([first.statusCode, first.json().error]).toEqual([409, "memoria_insuficiente"]);
    expect(await total()).toBe(3584);
  });
});
