import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  BackupBusy,
  type BackupTarget,
  backupDefaults,
  SaveNotPaused,
  startBackup,
} from "../src/backups/backups.js";
import { serverBackups, servers } from "../src/db/schema.js";
import { WingsUnavailable } from "../src/servers/wings.js";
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

const target = async (): Promise<BackupTarget> => ({
  ...(await h.rows()),
  key: h.config.secretKey ?? Buffer.alloc(0),
});
const backup = async () => startBackup(db, await target(), { kind: "manual" }, h.app.log);
const row = async (id: string) => (await db.select().from(serverBackups).where(eq(serverBackups.id, id)))[0];
const sent = (prefix: string) => wings.calls.filter((call) => call.startsWith(prefix));
const commands = () =>
  sent("POST /commands").flatMap((call) => (JSON.parse(call.slice(15)) as { commands: string[] }).commands);
const done = (
  id: string,
  body: object = { successful: true, checksum: "ab12", checksum_type: "sha1", size: 4096 },
) => h.remote("POST", `/backups/${id}`, body);

describe("cópia do mundo (E2-06)", () => {
  it("com o servidor desligado, pede a cópia ao Wings sem comandos e guarda a etiqueta da revisão", async () => {
    const created = await backup();
    expect(created).toMatchObject({
      kind: "manual",
      status: "creating",
      revision: 3,
      minecraftVersion: "1.21.4",
      paperBuild: 232,
      jarSha256: "2".repeat(64),
      savePaused: false,
    });
    expect(sent("POST /backup")).toEqual([
      `POST /backup ${JSON.stringify({ adapter: "wings", uuid: created.id, ignore: "" })}`,
    ]);
    expect(commands()).toEqual([]);

    expect((await done(created.id)).statusCode).toBe(204);
    const fresh = await row(created.id);
    expect(fresh).toMatchObject({ status: "ready", checksum: "sha1:ab12", sizeBytes: 4096, failure: null });
    expect(fresh?.finishedAt).not.toBeNull();
    expect(commands()).toEqual([]);
  });

  it("com o servidor ligado, pausa a gravação antes da cópia e liga de novo quando o Wings termina", async () => {
    wings.state = "running";
    const { id, savePaused } = await backup();
    expect(savePaused).toBe(true);
    expect(commands()).toEqual([
      "save-off",
      "save-all flush",
      `say Backup ${id.slice(0, 8)} do mundo em andamento`,
    ]);
    // A cópia só começa depois de o jogo dizer que salvou.
    const order = wings.calls.map((call) => call.split(" ")[1]);
    expect(order.lastIndexOf("/logs")).toBeGreaterThan(order.lastIndexOf("/commands"));
    expect(order.lastIndexOf("/logs")).toBeLessThan(order.indexOf("/backup"));

    expect((await done(id)).statusCode).toBe(204);
    expect(commands().at(-1)).toBe("save-on");
  });

  it("se o jogo não confirmar que salvou, não copia nada e liga a gravação de novo", async () => {
    wings.state = "running";
    wings.saveSilent = true;
    await expect(backup()).rejects.toBeInstanceOf(SaveNotPaused);
    expect(sent("POST /backup")).toEqual([]);
    expect(commands().at(-1)).toBe("save-on");
    const [failed] = await db.select().from(serverBackups);
    expect(failed).toMatchObject({ status: "failed", failure: "gravacao_nao_pausada" });
  });

  it("um backup por vez: o segundo espera o primeiro terminar", async () => {
    const first = await backup();
    await expect(backup()).rejects.toBeInstanceOf(BackupBusy);
    await done(first.id);
    expect((await backup()).status).toBe("creating");
  });

  it("com o Wings fora do ar, o backup fica como falho sem travar o próximo", async () => {
    wings.down = true;
    await expect(backup()).rejects.toBeInstanceOf(WingsUnavailable);
    const [failed] = await db.select().from(serverBackups);
    expect(failed).toMatchObject({ status: "failed", failure: "maquina_indisponivel" });
    wings.down = false;
    expect((await backup()).status).toBe("creating");
  });
});

describe("aviso do Wings ao terminar o backup", () => {
  it("cópia que falhou fica como falha e a gravação volta", async () => {
    wings.state = "running";
    const { id } = await backup();
    expect(
      (await done(id, { successful: false, checksum: "", checksum_type: "sha1", size: 0 })).statusCode,
    ).toBe(204);
    expect(await row(id)).toMatchObject({
      status: "failed",
      failure: "copia_falhou",
      checksum: null,
      sizeBytes: null,
    });
    expect(commands().at(-1)).toBe("save-on");
  });

  it("backup que o painel não conhece recebe 404, e o Wings apaga o arquivo", async () => {
    const unknown = await done(randomUUID());
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().errors[0].code).toBe("nao_encontrado");
  });

  it("sem o token da máquina, o aviso é recusado e nada muda", async () => {
    const { id } = await backup();
    const anonymous = await h.app.inject({
      method: "POST",
      url: `/api/remote/backups/${id}`,
      payload: { successful: true, checksum: "ab12", checksum_type: "sha1", size: 1 },
    });
    expect(anonymous.statusCode).toBe(401);
    expect((await row(id))?.status).toBe("creating");
  });
});
