import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ApplyFailed, applyRevision } from "../src/revisions/apply.js";
import { type RevisionRow, serial } from "../src/revisions/store.js";
import {
  db,
  firstAndNext,
  type Harness,
  nextRevision,
  prepare,
  start,
  stop,
  wings,
} from "./apoio-revisoes.js";

let h: Harness;

async function apply(from: RevisionRow, to: RevisionRow) {
  const { server, machine } = await h.rows();
  const key = h.config.secretKey ?? Buffer.alloc(0);
  return serial(h.serverId, () => applyRevision(db, { server, machine, key }, from, to));
}

const powers = () => wings.calls.filter((call) => call.startsWith("POST /power"));

/** Como o Wings real: pedido de energia no meio de outra ação responde 202 e é descartado. */
function lockedPower(busy: () => boolean) {
  const real = globalThis.fetch;
  const dropped: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    if (String(input).endsWith("/power") && busy()) {
      dropped.push(wings.state);
      return Promise.resolve(new Response(null, { status: 202 }));
    }
    return real(input, init);
  });
  return dropped;
}

describe("aplicar confere o arquivo e o reinício", () => {
  beforeAll(start);
  afterEach(async () => {
    vi.restoreAllMocks();
    await h.app.close();
  });
  afterAll(stop);

  it("tira do arquivo a chave que ficou de uma tentativa que falhou", async () => {
    h = await prepare("motd=base\n");
    // A revisão 2 criou max-players, não chegou ao servidor e a volta do arquivo falhou.
    const { first } = await firstAndNext(h, { properties: { motd: "base", "max-players": "16" } });
    wings.disk.set("server.properties", "motd=base\nmax-players=16\n");
    const third = await nextRevision(h, first.config);
    expect(await apply(first, third)).toBe("next_start");
    expect(wings.disk.get("server.properties")).toBe("motd=base\n");
  });

  it("espera o servidor terminar de ligar antes de pedir o reinício", async () => {
    h = await prepare("motd=base\n");
    const { first, second } = await firstAndNext(h, { properties: { motd: "novo" } });
    wings.state = "starting";
    setTimeout(() => {
      wings.state = "running";
      wings.startedAt = Date.now();
    }, 50);
    const dropped = lockedPower(() => wings.state === "starting" || wings.state === "stopping");
    expect(await apply(first, second)).toBe("restarted");
    expect(dropped).toEqual([]);
    expect(powers()).toEqual(['POST /power {"action":"restart"}']);
    expect((await h.rows()).server.appliedRevision).toBe(2);
  });

  it("reinício aceito com 202 que não acontece não vira 'reiniciou'", async () => {
    h = await prepare("motd=base\n");
    const { first, second } = await firstAndNext(h, { properties: { motd: "novo" } });
    wings.state = "running";
    const dropped = lockedPower(() => true);
    await expect(apply(first, second)).rejects.toThrow(ApplyFailed);
    expect(dropped).toEqual(["running"]);
    // Não aplicou: o servidor segue na revisão 1, com o arquivo dela.
    expect((await h.rows()).server.appliedRevision).toBe(1);
    expect(wings.disk.get("server.properties")).toBe("motd=base\n");
  });

  it("servidor que não termina de desligar não recebe reinício e a publicação falha", async () => {
    h = await prepare("motd=base\n");
    const { first, second } = await firstAndNext(h, { properties: { motd: "novo" } });
    wings.state = "stopping";
    await expect(apply(first, second)).rejects.toThrow("não terminou de reiniciar a tempo");
    expect(powers()).toEqual([]);
    expect((await h.rows()).server.appliedRevision).toBe(1);
  });
});
