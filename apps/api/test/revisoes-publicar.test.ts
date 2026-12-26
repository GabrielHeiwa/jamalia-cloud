import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { machines, serverDrafts, servers } from "../src/db/schema.js";
import { db, type Harness, prepare, start, stop, wings } from "./apoio-revisoes.js";

const PROPERTIES =
  "# Minecraft server properties\nmotd=Servidor dos amigos\nserver-port=25601\nrcon.password=segredo-do-rcon\n";
const DRAFT = { minecraftVersion: "1.21.4", memoryMb: 2048, properties: { motd: "Servidor dos amigos" } };

let h: Harness;
const save = (changes: object) => h.api("PUT", "/draft", { ...DRAFT, ...changes });
const publish = (body: object = {}) => h.api("POST", "/draft/publish", { baseRevision: 1, ...body });
const powers = () => wings.calls.filter((call) => call.startsWith("POST /power"));
const applied = async () => (await h.rows()).server.appliedRevision;

beforeAll(start);
afterEach(async () => {
  await h.app.close();
});
afterAll(stop);

describe("publicar o rascunho (E2-02)", () => {
  it("desligado: cria a revisão, apaga o rascunho e vale no próximo ligar", async () => {
    h = await prepare(PROPERTIES);
    await save({ memoryMb: 4096, properties: { motd: "Novo nome" } });
    wings.calls = [];
    const published = await publish({ note: "  mais memória  " });
    expect(published.statusCode).toBe(201);
    expect(published.json()).toMatchObject({
      applied: "next_start",
      revision: { number: 2, author: "dono", note: "mais memória", restoredFrom: null },
    });
    expect(powers()).toEqual([]);
    expect(await applied()).toBe(2);
    expect(await db.select().from(serverDrafts)).toEqual([]);
    expect(wings.disk.get("server.properties")).toContain("motd=Novo nome\n");
    const history = (await h.api("GET", "/revisions")).json();
    expect(history).toMatchObject({ currentRevision: 2, appliedRevision: 2 });
    expect(history.revisions.map((item: { number: number }) => item.number)).toEqual([2, 1]);
  });

  it("ligado: server.properties reinicia; só CPU e disco valem sem reiniciar", async () => {
    h = await prepare(PROPERTIES);
    wings.state = "running";
    await save({ properties: { motd: "Novo nome" } });
    wings.calls = [];
    expect((await publish()).json().applied).toBe("restarted");
    expect(powers()).toEqual(['POST /power {"action":"restart"}']);

    await save({ properties: { motd: "Novo nome" }, cpuPercent: 150, diskMb: 8192 });
    wings.calls = [];
    expect((await publish({ baseRevision: 2 })).json().applied).toBe("live");
    expect(powers()).toEqual([]);
    expect(wings.calls).toContain("POST /sync");
  });

  it("troca de versão: reinstala sem apagar o mundo e liga de novo; versão mais antiga pede confirmação", async () => {
    h = await prepare(PROPERTIES);
    wings.state = "running";
    wings.disk.set("world/level.dat", "mundo");
    await save({ minecraftVersion: "26.1" });
    wings.calls = [];
    expect((await publish()).json().applied).toBe("reinstalling");
    expect(wings.calls).toContain("POST /reinstall");
    expect((await h.rows()).server).toMatchObject({
      state: "installing",
      pendingRevision: 2,
      paperBuild: 40,
    });
    // Durante a troca, nada de publicar de novo.
    await save({ minecraftVersion: "1.20.6" });
    expect((await publish({ baseRevision: 2 })).json().error).toBe("servidor_instalando");
    await h.remote("POST", `/servers/${h.serverId}/install`, { successful: true, reinstall: true });
    expect((await h.rows()).server).toMatchObject({ state: "offline", appliedRevision: 2 });
    wings.installing = false;
    await vi.waitFor(() => expect(wings.state).toBe("running"), { timeout: 3000 });
    expect(powers()).toEqual(['POST /power {"action":"stop"}', 'POST /power {"action":"start"}']);
    expect(wings.disk.get("world/level.dat")).toBe("mundo");

    const refused = await publish({ baseRevision: 2 });
    expect([refused.statusCode, refused.json().error]).toEqual([409, "versao_mais_antiga"]);
    const confirmed = await publish({ baseRevision: 2, confirmDowngrade: true });
    expect([confirmed.statusCode, confirmed.json().applied]).toEqual([201, "reinstalling"]);
  });

  it("recusa sem rascunho, revisão desatualizada, sem mudanças e sem memória na máquina", async () => {
    h = await prepare(PROPERTIES);
    const error = async (body: object = {}) => {
      const response = await publish(body);
      return [response.statusCode, response.json().error];
    };
    expect(await error()).toEqual([409, "sem_rascunho"]);
    await save({});
    expect(await error()).toEqual([409, "sem_mudancas"]);
    await save({ memoryMb: 8192 });
    expect(await error({ baseRevision: 5 })).toEqual([409, "revisao_desatualizada"]);
    await db.update(machines).set({ memoryTotalMb: 6144 });
    expect(await error()).toEqual([409, "memoria_insuficiente"]);
    expect(await error({ note: "x".repeat(201) })).toEqual([400, "dados_invalidos"]);
    // Nada foi criado.
    expect((await h.api("GET", "/revisions")).json().currentRevision).toBe(1);
  });

  it("máquina fora do ar: a revisão fica criada e aplicar de novo leva ao servidor", async () => {
    h = await prepare(PROPERTIES);
    await save({ memoryMb: 4096 });
    wings.failing.add("/sync");
    const failed = await publish();
    expect([failed.statusCode, failed.json().error]).toEqual([502, "revisao_nao_aplicada"]);
    expect((await h.api("GET", "/revisions")).json()).toMatchObject({
      currentRevision: 2,
      appliedRevision: 1,
    });
    expect((await h.rows()).server.memoryMb).toBe(2048);
    wings.failing.clear();
    const retried = await h.api("POST", "/revisions/apply");
    expect(retried.statusCode).toBe(200);
    expect(retried.json()).toMatchObject({ applied: "next_start", revision: { number: 2 } });
    expect((await h.rows()).server).toMatchObject({ appliedRevision: 2, memoryMb: 4096 });
    expect((await h.api("POST", "/revisions/apply")).json().error).toBe("ja_aplicada");
  });
});

describe("voltar para uma revisão (E2-04, E2-05)", () => {
  it("cria uma revisão nova igual à antiga, com as senhas dela, sem mexer no mundo nem no rascunho", async () => {
    h = await prepare(PROPERTIES);
    wings.disk.set("world/level.dat", "mundo");
    await save({
      memoryMb: 4096,
      properties: { motd: "Novo nome" },
      secrets: { "rcon.password": "senha-nova" },
    });
    await publish();
    await save({ memoryMb: 3072 });
    const restored = await h.api("POST", "/revisions/1/restore", { baseRevision: 2 });
    expect(restored.statusCode).toBe(201);
    expect(restored.json()).toMatchObject({
      applied: "next_start",
      revision: { number: 3, restoredFrom: 1 },
    });
    const [first, third] = await Promise.all(
      [1, 3].map(async (n) => (await h.api("GET", `/revisions/${n}`)).json()),
    );
    expect(third.config).toEqual(first.config);
    expect(wings.disk.get("server.properties")).toBe(PROPERTIES);
    expect(wings.disk.get("world/level.dat")).toBe("mundo");
    expect((await h.rows()).server).toMatchObject({ appliedRevision: 3, memoryMb: 2048 });
    expect((await db.select().from(serverDrafts))[0]?.config.memoryMb).toBe(3072);

    const again = await h.api("POST", "/revisions/3/restore", { baseRevision: 3 });
    expect(again.json().error).toBe("sem_mudancas");
    expect((await h.api("POST", "/revisions/1/restore", { baseRevision: 2 })).json().error).toBe(
      "revisao_desatualizada",
    );
    expect((await h.api("POST", "/revisions/9/restore", { baseRevision: 3 })).statusCode).toBe(404);
  });

  it("senhas ficam fora do git, das diferenças e das respostas", async () => {
    h = await prepare(PROPERTIES);
    await save({ secrets: { "rcon.password": "senha-nova", "management-server-secret": "outra-senha" } });
    const responses = [(await h.api("GET", "/draft")).body, (await publish()).body];
    responses.push((await h.api("POST", "/revisions/1/restore", { baseRevision: 2 })).body);
    for (const path of ["/revisions", "/revisions/2", "/revisions/2/diff", "/revisions/1/diff"]) {
      responses.push((await h.api("GET", path)).body);
    }
    const git = execFileSync("git", ["-C", join(h.config.revisionsDir, h.serverId), "log", "-p", "--all"], {
      encoding: "utf8",
    });
    expect(git.split("\ncommit ").length).toBe(3);
    for (const text of [git, ...responses]) {
      for (const secret of ["segredo-do-rcon", "senha-nova", "outra-senha"])
        expect(text).not.toContain(secret);
    }
    // Na máquina, o server.properties tem a senha da revisão aplicada (a 1, depois de voltar).
    expect(wings.disk.get("server.properties")).toContain("rcon.password=segredo-do-rcon");
    expect(wings.disk.get("server.properties")).not.toContain("management-server-secret");
    expect((await db.select().from(servers))[0]?.appliedRevision).toBe(3);
  });
});
