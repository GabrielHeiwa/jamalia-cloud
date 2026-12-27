import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type Harness, prepare, start, stop, wings } from "./apoio-revisoes.js";

let h: Harness;
beforeAll(start);
afterAll(stop);
afterEach(async () => {
  vi.restoreAllMocks();
  await h?.app.close();
});

const draft = async (change: object) => {
  const saved = await h.api("PUT", "/draft", {
    minecraftVersion: "1.21.4",
    memoryMb: 2048,
    properties: { motd: "base" },
    ...change,
  });
  expect(saved.statusCode).toBe(200);
  const { baseRevision, version } = saved.json();
  return { baseRevision, version };
};
/** Publica com a máquina recusando o /sync: a revisão fica criada e pendente. */
const pending = async (change: object) => {
  wings.failing.add("/sync");
  const published = await h.api("POST", "/draft/publish", await draft(change));
  wings.failing.clear();
  expect(published.statusCode).toBe(502);
};
const retry = (body: object) => h.api("POST", "/revisions/apply", body);
const applied = async () => (await h.rows()).server.appliedRevision;
const restarts = () => wings.calls.filter((call) => call.includes("restart")).length;
const disk = () => wings.disk.get("server.properties");

describe("aplicar de novo só o que a tela mostrou", () => {
  it("recusa a pendência antiga com a prévia da nova e responde com o número aplicado", async () => {
    h = await prepare("motd=base\n");
    await pending({ cpuPercent: 125 });
    await pending({ cpuPercent: 150 });
    const old = await retry({ revision: 2 });
    expect([old.statusCode, old.json().error, old.json().preview?.baseRevision]).toEqual([
      409,
      "previa_desatualizada",
      3,
    ]);
    expect(await applied()).toBe(1);
    const ok = await retry({ revision: 3 });
    expect([ok.statusCode, ok.json().revision.number, await applied()]).toEqual([200, 3, 3]);
  });

  it("um efeito mais forte só passa com a version da prévia nova", async () => {
    h = await prepare("motd=base\n");
    wings.state = "running";
    await pending({ cpuPercent: 125 });
    wings.disk.set("server.properties", "motd=outro\n");
    const first = await retry({ revision: 2 });
    const { preview } = first.json();
    expect([first.statusCode, preview.needs, restarts(), disk()]).toEqual([
      409,
      "restart",
      0,
      "motd=outro\n",
    ]);
    expect((await retry({ revision: 2, version: "outra" })).statusCode).toBe(409);
    const ok = await retry({ revision: 2, version: preview.version });
    expect([ok.statusCode, ok.json().applied, restarts(), disk()]).toEqual([
      200,
      "restarted",
      1,
      "motd=base\n",
    ]);
  });

  it("sem ler o arquivo da máquina, não aplica nada", async () => {
    h = await prepare("motd=base\n");
    await pending({ cpuPercent: 125 });
    wings.down = true;
    const r = await retry({ revision: 2 });
    wings.down = false;
    expect([r.statusCode, r.json().error, await applied()]).toEqual([502, "maquina_indisponivel", 1]);
  });
});
