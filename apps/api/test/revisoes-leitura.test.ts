import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { serverRevisions } from "../src/db/schema.js";
import { db, type Harness, prepare, start, stop, wings } from "./apoio-revisoes.js";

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
const revisions = async () => (await db.select().from(serverRevisions)).length;
// Sem contar o backup do mundo antes de publicar (comandos de salvar e a cópia).
const sent = () => wings.calls.filter((call) => /^POST (?!\/commands|\/backup)/.test(call)).length;
const disk = () => wings.disk.get("server.properties");
/** A próxima leitura do arquivo na máquina falha; as outras passam. */
const failNextRead = () => {
  const real = globalThis.fetch;
  let failed = false;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    if (failed || !String(input).includes("/files/contents")) return real(input, init);
    failed = true;
    return Promise.resolve(new Response(null, { status: 503 }));
  });
};

describe("sem ler o arquivo da máquina ao confirmar, nada é gravado", () => {
  it("publicar responde 502 e não cria a revisão", async () => {
    h = await prepare("motd=base\n");
    wings.state = "running";
    const seen = await draft({ cpuPercent: 125 });
    wings.disk.set("server.properties", "motd=mudou\n");
    wings.calls = [];
    failNextRead();
    const r = await h.api("POST", "/draft/publish", seen);
    expect([r.statusCode, r.json().error, await revisions(), sent(), disk()]).toEqual([
      502,
      "maquina_indisponivel",
      1,
      0,
      "motd=mudou\n",
    ]);
  });

  it("voltar responde 502 e não cria a revisão", async () => {
    h = await prepare("motd=base\n");
    wings.state = "running";
    expect((await h.api("POST", "/draft/publish", await draft({ cpuPercent: 125 }))).statusCode).toBe(201);
    const { version } = (await h.api("GET", "/revisions/1/diff")).json();
    wings.disk.set("server.properties", "motd=mudou\n");
    wings.calls = [];
    failNextRead();
    const r = await h.api("POST", "/revisions/1/restore", { baseRevision: 2, version });
    expect([r.statusCode, r.json().error, await revisions(), sent()]).toEqual([
      502,
      "maquina_indisponivel",
      2,
      0,
    ]);
  });
});

it("o arquivo muda entre a prévia e a aplicação: não reinicia e não grava", async () => {
  h = await prepare("motd=base\n");
  wings.state = "running";
  const confirmed = await draft({ cpuPercent: 125 });
  const before = (await h.rows()).server;
  const real = globalThis.fetch;
  let reads = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const response = await real(input, init);
    // Depois da leitura da confirmação, outro programa muda o arquivo na máquina.
    if (String(input).includes("/files/contents") && ++reads === 1) {
      wings.disk.set("server.properties", "motd=outro\n");
    }
    return response;
  });
  wings.calls = [];
  const published = await h.api("POST", "/draft/publish", confirmed);
  expect([published.statusCode, published.json().error, sent(), disk()]).toEqual([
    502,
    "revisao_nao_aplicada",
    0,
    "motd=outro\n",
  ]);
  expect((await h.rows()).server).toMatchObject({ cpuPercent: before.cpuPercent, appliedRevision: 1 });
});
