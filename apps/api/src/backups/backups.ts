import { and, desc, eq, or } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db/client.js";
import {
  type backupFailures,
  type backupKinds,
  type machines,
  serverBackups,
  servers,
} from "../db/schema.js";
import { rewriteApplied } from "../revisions/apply.js";
import { serial } from "../revisions/store.js";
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
/** Um backup deste servidor está sendo restaurado. */
export class RestoreBusy extends Error {}
/** O arquivo do backup não está mais na máquina. */
export class BackupMissing extends Error {}

/** Algum backup deste servidor está sendo restaurado agora? */
export async function isRestoring(db: Db, serverId: string) {
  const [row] = await db
    .select({ id: serverBackups.id })
    .from(serverBackups)
    .where(and(eq(serverBackups.serverId, serverId), eq(serverBackups.restoreStatus, "restoring")))
    .limit(1);
  return Boolean(row);
}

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
  input: { kind: (typeof backupKinds)[number]; note?: string | null; weekly?: boolean; createdAt?: Date },
  log: FastifyBaseLogger,
): Promise<BackupRow> {
  const { server } = target;
  if (await isRestoring(db, server.id)) throw new RestoreBusy();
  let row: BackupRow | undefined;
  try {
    [row] = await db
      .insert(serverBackups)
      .values({
        serverId: server.id,
        kind: input.kind,
        weekly: input.weekly ?? false,
        createdAt: input.createdAt,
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

/** O backup antes de publicar ou voltar não ficou pronto (falhou ou passou do prazo). */
export class BackupFailed extends Error {}

/**
 * Desiste de um backup sem aviso do Wings: vira `failed` com `sem_resposta` e a gravação do jogo
 * volta. Um aviso que chegue depois ainda marca o backup como pronto (`finishBackup`).
 */
export async function expire(db: Db, target: BackupTarget, id: string, log: FastifyBaseLogger) {
  const [gone] = await db
    .update(serverBackups)
    .set({ status: "failed", failure: "sem_resposta", finishedAt: new Date() })
    .where(and(eq(serverBackups.id, id), eq(serverBackups.status, "creating")))
    .returning();
  if (gone?.savePaused) await resumeSaving(target, log);
  return Boolean(gone);
}

/**
 * Faz um backup e espera o aviso do Wings por até `waitMs` (E2-04 e E2-07: antes de publicar e
 * de voltar). Pronto, devolve o backup; senão `BackupFailed`, além dos erros de `startBackup`.
 */
export async function backupAndWait(
  db: Db,
  target: BackupTarget,
  kind: "publish" | "before_revert",
  waitMs: number,
  log: FastifyBaseLogger,
): Promise<BackupRow> {
  const { id } = await startBackup(db, target, { kind }, log);
  const deadline = Date.now() + waitMs;
  for (;;) {
    const [now] = await db.select().from(serverBackups).where(eq(serverBackups.id, id));
    if (now?.status === "ready") return now;
    if (!now || now.status === "failed") throw new BackupFailed();
    if (Date.now() >= deadline && (await expire(db, target, id, log))) throw new BackupFailed();
    await sleep(backupDefaults.pollMs);
  }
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
  // A gravação volta antes de o backup ficar pronto: quem espera por ele (publicar, voltar)
  // só segue com o jogo salvando de novo.
  if (backup.savePaused) await resumeSaving({ ...target, server }, log);
  const [marked] = await db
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
    )
    .returning({ status: serverBackups.status });
  if (marked?.status === "ready") {
    await prune(db, { ...target, server }, log).catch((error: unknown) => {
      log.warn({ err: error, server: server.id }, "não deu para apagar os backups antigos");
    });
  }
  return true;
}

/**
 * Apaga o que passou da conta (E2-07, E2-08), contando só os prontos de cada servidor: os 7
 * diários mais novos, os 4 semanais mais novos (mesmo fora dos 7), os 10 mais novos de
 * publicação e de antes de voltar. Manual nunca sai sozinho. Um automático que falhou sai
 * quando outro mais novo do mesmo tipo está pronto. Nada que esteja sendo restaurado sai.
 */
export async function prune(db: Db, target: BackupTarget, log: FastifyBaseLogger): Promise<number> {
  const rows = await db
    .select()
    .from(serverBackups)
    .where(eq(serverBackups.serverId, target.server.id))
    .orderBy(desc(serverBackups.createdAt));
  const ready = rows.filter((row) => row.status === "ready");
  const keep = new Set<string>();
  for (const kind of ["daily", "publish", "before_revert"] as const) {
    for (const row of ready.filter((r) => r.kind === kind).slice(0, RETENTION[kind])) keep.add(row.id);
  }
  const weekly = ready.filter((row) => row.kind === "daily" && row.weekly).slice(0, RETENTION.weekly);
  for (const row of weekly) keep.add(row.id);
  const gone = rows.filter((row) => {
    if (row.kind === "manual" || row.restoreStatus === "restoring") return false;
    if (row.status === "ready") return !keep.has(row.id);
    const newest = ready.find((r) => r.kind === row.kind);
    return row.status === "failed" && newest !== undefined && newest.createdAt > row.createdAt;
  });
  let removed = 0;
  for (const row of gone) {
    try {
      await removeBackup(db, target, row);
      removed++;
    } catch (error) {
      log.warn({ err: error, backup: row.id }, "não deu para apagar um backup antigo");
    }
  }
  return removed;
}

/** Apaga o arquivo na máquina e a linha. Arquivo que já não existe não impede. */
export async function removeBackup(db: Db, target: BackupTarget, backup: BackupRow) {
  try {
    await call(target, `/backup/${backup.id}`, { method: "DELETE" });
  } catch (error) {
    if (!(error instanceof WingsRejected && error.status === 404)) throw error;
  }
  await db.delete(serverBackups).where(eq(serverBackups.id, backup.id));
}

/**
 * Pede ao Wings para trocar os arquivos do servidor pelos do backup. O Wings desliga o servidor
 * salvando (comando de parar, até 2 min), confere o arquivo inteiro antes de apagar qualquer
 * coisa e avisa ao terminar. Uma restauração por vez em cada servidor, pelo índice do banco.
 * Rode dentro de `serial`, para não cruzar com uma publicação.
 */
export async function startRestore(db: Db, target: BackupTarget, backup: BackupRow): Promise<BackupRow> {
  const byId = eq(serverBackups.id, backup.id);
  const before = {
    restoreStatus: backup.restoreStatus,
    restoreStartedAt: backup.restoreStartedAt,
    restoreFinishedAt: backup.restoreFinishedAt,
  };
  try {
    await db
      .update(serverBackups)
      .set({ restoreStatus: "restoring", restoreStartedAt: new Date(), restoreFinishedAt: null })
      .where(byId);
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "23505") throw new RestoreBusy();
    throw error;
  }
  try {
    await call(target, `/backup/${backup.id}/restore`, {
      method: "POST",
      json: { adapter: "wings", truncate_directory: true },
    });
  } catch (error) {
    // O Wings não começou: o backup volta a mostrar a restauração anterior.
    await db.update(serverBackups).set(before).where(byId);
    if (error instanceof WingsRejected && error.status === 404) throw new BackupMissing();
    if (error instanceof WingsRejected && error.status === 409) throw new RestoreBusy();
    throw error;
  }
  const [fresh] = await db.select().from(serverBackups).where(byId);
  return fresh ?? backup;
}

/**
 * Aviso do Wings ao terminar a restauração. Antes de marcar o fim, o server.properties volta a
 * ser o da revisão aplicada (senhas e configurações seguem o painel, não o backup), também
 * quando a restauração falhou no meio. O servidor fica desligado.
 */
export async function finishRestore(
  db: Db,
  target: Omit<BackupTarget, "server">,
  id: string,
  successful: boolean,
  log: FastifyBaseLogger,
): Promise<boolean> {
  const [found] = await db
    .select({ backup: serverBackups, server: servers })
    .from(serverBackups)
    .innerJoin(servers, eq(serverBackups.serverId, servers.id))
    .where(and(eq(serverBackups.id, id), eq(servers.machineId, target.machine.id)));
  if (!found) return false;
  const { backup, server } = found;
  if (backup.restoreStatus !== "restoring") return true;
  await serial(server.id, async () => {
    try {
      await rewriteApplied(db, { ...target, server });
    } catch (error) {
      log.warn({ err: error, server: server.id }, "server.properties não voltou para a revisão aplicada");
    }
  });
  await db
    .update(serverBackups)
    .set({ restoreStatus: successful ? "done" : "failed", restoreFinishedAt: new Date() })
    .where(and(eq(serverBackups.id, id), eq(serverBackups.restoreStatus, "restoring")));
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
