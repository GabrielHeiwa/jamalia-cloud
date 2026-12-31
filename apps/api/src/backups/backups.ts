import { and, eq, or } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db/client.js";
import {
  type backupFailures,
  type backupKinds,
  type machines,
  serverBackups,
  servers,
} from "../db/schema.js";
import { plainLine } from "../servers/console.js";
import { WingsRejected, WingsUnavailable, wingsFetch } from "../servers/wings.js";

export type BackupRow = typeof serverBackups.$inferSelect;
type MachineRow = typeof machines.$inferSelect;
type ServerRow = typeof servers.$inferSelect;

export interface BackupTarget {
  server: ServerRow;
  machine: MachineRow;
  key: Buffer;
}

/** Já tem um backup copiando neste servidor. */
export class BackupBusy extends Error {}
/** O jogo não confirmou que salvou e pausou a gravação; nada foi copiado. */
export class SaveNotPaused extends Error {}

export const backupDefaults = {
  /** Intervalo entre as leituras do console esperando o jogo salvar. */
  pollMs: 500,
  /** Quanto esperar o jogo dizer que salvou (E2-07, risco do mundo pela metade). */
  saveTimeoutMs: 60_000,
};

/** Quantos ficam de cada tipo (E2-07); o manual só sai quando o dono apaga (E2-08). */
export const RETENTION = { daily: 7, weekly: 4, publish: 10, before_revert: 10 } as const;

const call = (
  { server, machine, key }: BackupTarget,
  path: string,
  init?: Parameters<typeof wingsFetch>[3],
) => wingsFetch(machine, key, `/api/servers/${server.id}${path}`, init);
const commands = (target: BackupTarget, list: string[]) =>
  call(target, "/commands", { method: "POST", json: { commands: list } });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function liveState(target: BackupTarget) {
  const { state } = (await (await call(target, "")).json()) as { state?: string };
  return state ?? "offline";
}

/**
 * Pausa a gravação e salva tudo: `save-off`, `save-all flush` e um aviso com o número do backup.
 * Os comandos rodam em ordem; quando o aviso aparece no console, o "Saved the game" logo antes
 * dele prova que o mundo inteiro já está no disco e que nada mais será gravado durante a cópia.
 */
async function pauseSaving(target: BackupTarget, id: string) {
  const marker = `Backup ${id.slice(0, 8)} do mundo em andamento`;
  await commands(target, ["save-off", "save-all flush", `say ${marker}`]);
  const deadline = Date.now() + backupDefaults.saveTimeoutMs;
  while (Date.now() < deadline) {
    await sleep(backupDefaults.pollMs);
    const { data } = (await (await call(target, "/logs?size=100")).json()) as { data?: string[] };
    const lines = (data ?? []).map(plainLine);
    const at = lines.findLastIndex((line) => line.includes(marker));
    for (let i = at - 1; at >= 0 && i >= 0; i--) {
      const line = lines[i] ?? "";
      if (line.includes("Saved the game")) return true;
      if (line.includes("Automatic saving is now disabled") || /Backup \w{8} do mundo/.test(line)) break;
    }
  }
  return false;
}

/** Liga a gravação de novo; com o servidor desligado não há o que ligar. */
async function resumeSaving(target: BackupTarget, log: FastifyBaseLogger) {
  try {
    if ((await liveState(target)) === "running") await commands(target, ["save-on"]);
  } catch (error) {
    log.warn({ err: error, server: target.server.id }, "não deu para ligar a gravação do jogo de novo");
  }
}

async function fail(db: Db, id: string, failure: (typeof backupFailures)[number]) {
  await db
    .update(serverBackups)
    .set({ status: "failed", failure, finishedAt: new Date() })
    .where(eq(serverBackups.id, id));
}

/**
 * Começa um backup: grava a linha (um por vez por servidor, pelo índice do banco), pausa a
 * gravação se o servidor estiver ligado e pede a cópia ao Wings, que avisa ao terminar.
 */
export async function startBackup(
  db: Db,
  target: BackupTarget,
  input: { kind: (typeof backupKinds)[number]; note?: string | null; weekly?: boolean },
  log: FastifyBaseLogger,
): Promise<BackupRow> {
  const { server } = target;
  let row: BackupRow | undefined;
  try {
    [row] = await db
      .insert(serverBackups)
      .values({
        serverId: server.id,
        kind: input.kind,
        weekly: input.weekly ?? false,
        note: input.note ?? null,
        revision: server.appliedRevision,
        minecraftVersion: server.minecraftVersion,
        paperBuild: server.paperBuild,
        jarSha256: server.jarSha256,
      })
      .returning();
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "23505") throw new BackupBusy();
    throw error;
  }
  if (!row) throw new Error("backup não foi gravado");
  const id = row.id;
  let paused = false;
  try {
    let state = await liveState(target);
    // Desligando, o jogo está salvando: espera desligar e copia direto.
    for (const deadline = Date.now() + backupDefaults.saveTimeoutMs; state === "stopping"; ) {
      if (Date.now() > deadline) break;
      await sleep(backupDefaults.pollMs);
      state = await liveState(target);
    }
    if (state !== "offline") {
      paused = state !== "stopping" && (await pauseSaving(target, id));
      if (!paused) {
        await resumeSaving(target, log);
        await fail(db, id, "gravacao_nao_pausada");
        throw new SaveNotPaused();
      }
      await db.update(serverBackups).set({ savePaused: true }).where(eq(serverBackups.id, id));
    }
    await call(target, "/backup", { method: "POST", json: { adapter: "wings", uuid: id, ignore: "" } });
  } catch (error) {
    if (error instanceof WingsUnavailable || error instanceof WingsRejected) {
      if (paused) await resumeSaving(target, log);
      await fail(db, id, "maquina_indisponivel");
    }
    throw error;
  }
  const [fresh] = await db.select().from(serverBackups).where(eq(serverBackups.id, id));
  return fresh ?? row;
}

/** Aviso do Wings ao terminar a cópia. Só vale para backups dos servidores da própria máquina. */
export async function finishBackup(
  db: Db,
  target: Omit<BackupTarget, "server">,
  id: string,
  result: { successful: boolean; checksum?: string; checksum_type?: string; size?: number },
  log: FastifyBaseLogger,
): Promise<boolean> {
  const [found] = await db
    .select({ backup: serverBackups, server: servers })
    .from(serverBackups)
    .innerJoin(servers, eq(serverBackups.serverId, servers.id))
    .where(and(eq(serverBackups.id, id), eq(servers.machineId, target.machine.id)));
  if (!found) return false;
  const { backup, server } = found;
  const ok = result.successful && Boolean(result.checksum);
  await db
    .update(serverBackups)
    .set({
      status: ok ? "ready" : "failed",
      failure: ok ? null : "copia_falhou",
      sizeBytes: ok ? (result.size ?? null) : null,
      checksum: ok ? `${result.checksum_type || "sha1"}:${result.checksum}` : null,
      finishedAt: new Date(),
    })
    .where(
      and(
        eq(serverBackups.id, id),
        or(
          eq(serverBackups.status, "creating"),
          and(eq(serverBackups.status, "failed"), eq(serverBackups.failure, "sem_resposta")),
        ),
      ),
    );
  if (backup.savePaused) await resumeSaving({ ...target, server }, log);
  return true;
}

const iso = (date: Date | null) => date?.toISOString() ?? null;

/** O backup no formato do contrato (`Backup` em docs/api/openapi.yaml). */
export const publicBackup = (row: BackupRow) => ({
  id: row.id,
  kind: row.kind,
  weekly: row.weekly,
  status: row.status,
  failure: row.failure,
  revision: row.revision,
  minecraftVersion: row.minecraftVersion,
  paperBuild: row.paperBuild,
  sizeBytes: row.sizeBytes,
  checksum: row.checksum,
  savePaused: row.savePaused,
  note: row.note,
  createdAt: row.createdAt.toISOString(),
  finishedAt: iso(row.finishedAt),
  lastRestore:
    row.restoreStatus && row.restoreStartedAt
      ? {
          status: row.restoreStatus,
          startedAt: row.restoreStartedAt.toISOString(),
          finishedAt: iso(row.restoreFinishedAt),
        }
      : null,
});
