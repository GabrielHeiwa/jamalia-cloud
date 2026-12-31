import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { backupDefaults } from "../src/backups/backups.js";
import { serverBackups, servers } from "../src/db/schema.js";
import { db, type Harness, prepare, start, stop, wings } from "./apoio-revisoes.js";

// Prazos curtos: o jogo que não confirma o salvamento falha em 200 ms, não em um minuto.
Object.assign(backupDefaults, { pollMs: 5, saveTimeoutMs: 200 });

let h: Harness;
beforeAll(start);
afterAll(stop);
beforeEach(async () => {
  h = await prepare("motd=base\n");
  wings.autoFinish = false;
  await db.update(servers).set({ appliedRevision: 3 }).where(eq(servers.id, h.serverId));
});

const done = (id: string) =>
  h.remote("POST", `/backups/${id}`, {
    successful: true,
    checksum: "ab12",
    checksum_type: "sha1",
    size: 4096,
  });

describe("rotas dos backups (E2-06, E2-08)", () => {
  it("cria um backup manual com nota, mostra ele sozinho e na lista com a pasta, o horário e os limites", async () => {
    const created = await h.api("POST", "/backups", { note: "  antes da festa  " });
    expect(created.statusCode).toBe(202);
    const backup = created.json();
    expect(backup).toEqual({
      id: backup.id,
      kind: "manual",
      weekly: false,
      status: "creating",
      failure: null,
      revision: 3,
      minecraftVersion: "1.21.4",
      paperBuild: 232,
      sizeBytes: null,
      checksum: null,
      savePaused: false,
      note: "antes da festa",
      createdAt: backup.createdAt,
      finishedAt: null,
      lastRestore: null,
    });

    await done(backup.id);
    const one = await h.api("GET", `/backups/${backup.id}`);
    expect(one.statusCode).toBe(200);
    expect(one.json()).toMatchObject({ status: "ready", checksum: "sha1:ab12", sizeBytes: 4096 });

    const list = await h.api("GET", "/backups");
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({
      restoring: null,
      directory: "/srv/wings/backups",
      dailyHour: 4,
      retention: { daily: 7, weekly: 4, publish: 10, before_revert: 10 },
    });
    expect(list.json().backups.map((b: { id: string }) => b.id)).toEqual([backup.id]);
  });

  it("pedido sem corpo vale, e a lista vem do mais novo para o mais velho", async () => {
    const first = (await h.api("POST", "/backups")).json();
    await done(first.id);
    const second = await h.api("POST", "/backups");
    expect(second.statusCode).toBe(202);
    expect(second.json().note).toBeNull();
    const ids = (await h.api("GET", "/backups")).json().backups.map((b: { id: string }) => b.id);
    expect(ids).toEqual([second.json().id, first.id]);
  });

  it("se o jogo não confirmar que salvou, responde 502 gravacao_nao_pausada", async () => {
    wings.state = "running";
    wings.saveSilent = true;
    const created = await h.api("POST", "/backups");
    expect(created.statusCode).toBe(502);
    expect(created.json().error).toBe("gravacao_nao_pausada");
  });

  it("um backup por vez: o segundo pedido recebe 409 backup_em_andamento", async () => {
    expect((await h.api("POST", "/backups")).statusCode).toBe(202);
    const second = await h.api("POST", "/backups");
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toBe("backup_em_andamento");
  });

  it("com o Wings fora do ar responde 502 maquina_indisponivel", async () => {
    wings.down = true;
    const created = await h.api("POST", "/backups");
    expect(created.statusCode).toBe(502);
    expect(created.json().error).toBe("maquina_indisponivel");
  });

  it("recusa nota com quebra de linha, servidor instalando e servidor ou backup que não existe", async () => {
    expect((await h.api("POST", "/backups", { note: "a\nb" })).statusCode).toBe(400);
    expect((await h.api("GET", `/backups/${randomUUID()}`)).statusCode).toBe(404);
    const other = await h.app.inject({
      method: "POST",
      url: `/api/v1/servers/${randomUUID()}/backups`,
      cookies: h.cookies,
    });
    expect(other.statusCode).toBe(404);

    await db.update(servers).set({ state: "installing" }).where(eq(servers.id, h.serverId));
    const installing = await h.api("POST", "/backups");
    expect(installing.statusCode).toBe(409);
    expect(installing.json().error).toBe("servidor_instalando");
    expect(await db.select().from(serverBackups)).toEqual([]);
  });

  it("sem login não lista nem cria", async () => {
    const url = `/api/v1/servers/${h.serverId}/backups`;
    expect((await h.app.inject({ method: "GET", url })).statusCode).toBe(401);
    expect((await h.app.inject({ method: "POST", url })).statusCode).toBe(401);
  });
});
