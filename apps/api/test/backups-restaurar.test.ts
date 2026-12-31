import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { serverBackups, servers } from "../src/db/schema.js";
import { db, type Harness, prepare, start, stop, wings } from "./apoio-revisoes.js";

let h: Harness;
beforeAll(start);
afterAll(stop);
beforeEach(async () => {
  h = await prepare("motd=Mundo\n");
  wings.autoFinish = false;
  await h.api("GET", "/revisions");
});

const NAME = encodeURIComponent("Sobrevivência");
const confirm = { confirm: "Sobrevivência" };
const byId = (id: string) => eq(serverBackups.id, id);

/** Backup manual pronto, com a pasta do servidor de agora. */
async function readyBackup() {
  const { id } = (await h.api("POST", "/backups")).json();
  await h.remote("POST", `/backups/${id}`, { successful: true, checksum: "ab12", size: 10 });
  wings.calls = [];
  return id as string;
}

describe("restaurar um backup (E2-05, G-06)", () => {
  it("troca o mundo pelo do backup e grava de novo o server.properties da revisão aplicada", async () => {
    // O backup leva um server.properties mexido à mão; a restauração não pode trazer ele de volta.
    wings.disk.set("server.properties", "motd=Mexido\n");
    wings.disk.set("world/level.dat", "mundo de antes");
    const id = await readyBackup();
    wings.disk.set("world/level.dat", "mundo de depois");
    wings.state = "running";

    const started = await h.api("POST", `/backups/${id}/restore`, confirm);
    expect(started.statusCode).toBe(202);
    expect(started.json()).toMatchObject({ id, lastRestore: { status: "restoring", finishedAt: null } });
    expect(wings.calls).toEqual([`POST /backup/${id}/restore {"adapter":"wings","truncate_directory":true}`]);
    expect((await h.api("GET", "/backups")).json().restoring).toBe(id);

    const told = await h.remote("POST", `/backups/${id}/restore`, { successful: true });
    expect(told.statusCode).toBe(204);
    expect(wings.disk.get("world/level.dat")).toBe("mundo de antes");
    expect(wings.disk.get("server.properties")).toBe("motd=Mundo\n");
    expect(wings.state).toBe("offline");
    const after = (await h.api("GET", `/backups/${id}`)).json();
    expect(after.lastRestore).toEqual({
      status: "done",
      startedAt: started.json().lastRestore.startedAt,
      finishedAt: expect.any(String),
    });
    expect((await h.api("GET", "/backups")).json().restoring).toBeNull();
  });

  it("enquanto restaura, recusa ligar, publicar, voltar, aplicar, outro backup e apagar", async () => {
    const id = await readyBackup();
    await h.api("POST", `/backups/${id}/restore`, confirm);
    wings.calls = [];
    const busy = { error: "restauracao_em_andamento" };
    const tries = [
      await h.api("POST", "/power", { action: "start" }),
      await h.api("POST", "/power", { action: "stop" }),
      await h.api("POST", "/revisions/1/restore", { baseRevision: 1, version: "x" }),
      await h.api("POST", "/revisions/apply", {}),
      await h.api("POST", "/backups"),
      await h.api("POST", `/backups/${id}/restore`, confirm),
      await h.api("DELETE", `/backups/${id}?confirm=${NAME}`),
    ];
    for (const reply of tries) {
      expect(reply.statusCode).toBe(409);
      expect(reply.json()).toMatchObject(busy);
    }
    expect(wings.calls.filter((call) => call.startsWith("POST /"))).toEqual([]);
    expect(await db.select().from(serverBackups)).toHaveLength(1);
  });

  it("restauração que falhou fica `failed` e o server.properties volta do mesmo jeito", async () => {
    const id = await readyBackup();
    await h.api("POST", `/backups/${id}/restore`, confirm);
    wings.disk.set("server.properties", "motd=Pela metade\n");
    expect((await h.remote("POST", `/backups/${id}/restore`, { successful: false })).statusCode).toBe(204);
    expect((await h.api("GET", `/backups/${id}`)).json().lastRestore.status).toBe("failed");
    expect(wings.disk.get("server.properties")).toBe("motd=Mundo\n");
    expect((await h.api("POST", "/power", { action: "start" })).statusCode).toBe(202);
  });

  it("confere nome, estado do backup, versão, backup em andamento e o arquivo antes de pedir ao Wings", async () => {
    const id = await readyBackup();
    const code = async (body: object, backup = id) => {
      const reply = await h.api("POST", `/backups/${backup}/restore`, body);
      return [reply.statusCode, reply.json().error, reply.json().revision];
    };
    expect(await code({ confirm: "sobrevivência" })).toEqual([422, "confirmacao_invalida", undefined]);
    expect(await code({})).toEqual([400, "dados_invalidos", undefined]);
    expect(await code(confirm, "00000000-0000-4000-8000-000000000000")).toEqual([
      404,
      "nao_encontrado",
      undefined,
    ]);

    await db.update(serverBackups).set({ status: "failed", failure: "copia_falhou" }).where(byId(id));
    expect(await code(confirm)).toEqual([409, "backup_indisponivel", undefined]);
    await db.update(serverBackups).set({ status: "ready", failure: null, paperBuild: 100 }).where(byId(id));
    expect(await code(confirm)).toEqual([409, "versao_diferente", 1]);
    await db.update(serverBackups).set({ paperBuild: 232 }).where(byId(id));

    const copying = (await h.api("POST", "/backups")).json().id;
    expect(await code(confirm)).toEqual([409, "backup_em_andamento", undefined]);
    await db.delete(serverBackups).where(byId(copying));

    await db.update(servers).set({ state: "installing" }).where(eq(servers.id, h.serverId));
    expect(await code(confirm)).toEqual([409, "servidor_instalando", undefined]);
    await db.update(servers).set({ state: "offline" }).where(eq(servers.id, h.serverId));

    wings.calls = [];
    wings.backups.delete(id);
    expect(await code(confirm)).toEqual([409, "backup_sumiu", undefined]);
    wings.down = true;
    expect(await code(confirm)).toEqual([502, "maquina_indisponivel", undefined]);
    // O Wings não começou: nada mudou no backup.
    expect((await h.api("GET", `/backups/${id}`)).json().lastRestore).toBeNull();
    expect(wings.calls).toEqual([`POST /backup/${id}/restore {"adapter":"wings","truncate_directory":true}`]);
  });

  it("o aviso do Wings só vale com o token e para backups da própria máquina", async () => {
    const unknown = "00000000-0000-4000-8000-000000000000";
    expect((await h.remote("POST", `/backups/${unknown}/restore`, { successful: true })).statusCode).toBe(
      404,
    );
    const reply = await h.app.inject({
      method: "POST",
      url: `/api/remote/backups/${unknown}/restore`,
      payload: { successful: true },
    });
    expect(reply.statusCode).toBe(401);
  });
});

describe("apagar um backup (E2-08, G-06)", () => {
  it("com o nome certo, apaga o arquivo na máquina e tira da lista", async () => {
    const id = await readyBackup();
    const wrong = await h.api("DELETE", `/backups/${id}?confirm=outro`);
    expect([wrong.statusCode, wrong.json().error]).toEqual([422, "confirmacao_invalida"]);
    expect((await h.api("DELETE", `/backups/${id}`)).statusCode).toBe(400);
    expect(wings.calls).toEqual([]);

    expect((await h.api("DELETE", `/backups/${id}?confirm=${NAME}`)).statusCode).toBe(204);
    expect(wings.calls).toEqual([`DELETE /backup/${id}`]);
    expect(wings.backups.has(id)).toBe(false);
    expect((await h.api("GET", "/backups")).json().backups).toEqual([]);
  });

  it("arquivo que já sumiu sai da lista; máquina fora do ar ou cópia em andamento não apagam", async () => {
    const gone = await readyBackup();
    wings.backups.delete(gone);
    expect((await h.api("DELETE", `/backups/${gone}?confirm=${NAME}`)).statusCode).toBe(204);

    const kept = await readyBackup();
    wings.down = true;
    const down = await h.api("DELETE", `/backups/${kept}?confirm=${NAME}`);
    expect([down.statusCode, down.json().error]).toEqual([502, "maquina_indisponivel"]);
    wings.down = false;

    await db.update(serverBackups).set({ status: "creating" }).where(byId(kept));
    const copying = await h.api("DELETE", `/backups/${kept}?confirm=${NAME}`);
    expect([copying.statusCode, copying.json().error]).toEqual([409, "backup_em_andamento"]);
    expect((await db.select().from(serverBackups)).map((row) => row.id)).toEqual([kept]);
  });
});
