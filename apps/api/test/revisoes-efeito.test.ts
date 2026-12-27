import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { serverRevisions } from "../src/db/schema.js";
import { db, type Harness, prepare, start, stop, wings } from "./apoio-revisoes.js";

const PROPERTIES = "motd=Servidor dos amigos\nmax-players=18\n";
const DRAFT = {
  minecraftVersion: "1.21.4",
  memoryMb: 2048,
  cpuPercent: 125,
  properties: { motd: "Servidor dos amigos", "max-players": "18" },
};

let h: Harness;
const revisions = async () => (await db.select().from(serverRevisions)).length;
const writes = () => wings.calls.filter((call) => call.startsWith("POST /files/write"));

beforeAll(start);
afterEach(async () => {
  await h.app.close();
});
afterAll(stop);

describe("a prévia conta o server.properties da máquina", () => {
  it("arquivo editado à mão: a prévia avisa que o servidor reinicia, e aplicar cumpre", async () => {
    h = await prepare(PROPERTIES);
    wings.state = "running";
    expect((await h.api("GET", "/draft")).json().needs).toBe("nothing");
    wings.disk.set("server.properties", "motd=Servidor dos amigos\nmax-players=17\n");
    const draft = await h.api("PUT", "/draft", DRAFT);
    expect(draft.json()).toMatchObject({ needs: "restart" });
    expect(draft.json().reasons).toEqual([expect.stringContaining("o servidor reinicia")]);
    const { baseRevision, version } = draft.json();
    const published = await h.api("POST", "/draft/publish", { baseRevision, version });
    expect([published.statusCode, published.json().applied]).toEqual([201, "restarted"]);
    expect(wings.disk.get("server.properties")).toContain("max-players=18");
  });

  it("efeito mudou depois da prévia: 409 com a prévia nova, nada criado; confirmar de novo aplica", async () => {
    h = await prepare(PROPERTIES);
    wings.state = "running";
    const draft = (await h.api("PUT", "/draft", DRAFT)).json();
    expect([draft.needs, draft.reasons]).toEqual(["live", []]);
    wings.disk.set("server.properties", "motd=Servidor dos amigos\nmax-players=17\n");
    wings.calls = [];
    const stale = await h.api("POST", "/draft/publish", { baseRevision: 1, version: draft.version });
    expect([stale.statusCode, stale.json().error]).toEqual([409, "previa_desatualizada"]);
    const { preview } = stale.json();
    expect(preview).toMatchObject({ needs: "restart", baseRevision: 1 });
    expect(preview.version).not.toBe(draft.version);
    expect([await revisions(), writes()]).toEqual([1, []]);
    const again = await h.api("POST", "/draft/publish", { baseRevision: 1, version: preview.version });
    expect([again.statusCode, again.json().applied]).toEqual([201, "restarted"]);
  });

  it("voltar com o efeito mudado também pede para confirmar de novo", async () => {
    h = await prepare(PROPERTIES);
    const { version } = (await h.api("PUT", "/draft", DRAFT)).json();
    expect((await h.api("POST", "/draft/publish", { baseRevision: 1, version })).statusCode).toBe(201);
    const diff = (await h.api("GET", "/revisions/1/diff")).json();
    expect(diff.needs).toBe("live");
    wings.disk.set("server.properties", "motd=Outro nome\nmax-players=18\n");
    const stale = await h.api("POST", "/revisions/1/restore", { baseRevision: 2, version: diff.version });
    expect([stale.statusCode, stale.json().error, stale.json().preview?.needs]).toEqual([
      409,
      "previa_desatualizada",
      "restart",
    ]);
    expect(await revisions()).toBe(2);
  });

  it("máquina fora do ar na prévia: avisa que não leu o arquivo e mantém o efeito da comparação", async () => {
    h = await prepare(PROPERTIES);
    const saved = (await h.api("PUT", "/draft", DRAFT)).json();
    wings.down = true;
    const down = (await h.api("GET", "/draft")).json();
    wings.down = false;
    expect(down.needs).toBe("live");
    expect(down.reasons).toEqual([expect.stringContaining("Não deu para ler o server.properties")]);
    expect(down.version).toBe(saved.version);
  });
});
