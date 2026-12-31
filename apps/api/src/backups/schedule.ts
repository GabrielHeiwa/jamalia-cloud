import { and, desc, eq, gte, lt, ne } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { machines, serverBackups, servers } from "../db/schema.js";
import { serial } from "../revisions/store.js";
import { expire, startBackup } from "./backups.js";

export const scheduleDefaults = {
  /** De quanto em quanto tempo a agenda confere os diários e os backups presos. */
  intervalMs: 60_000,
  /** Backup ou restauração sem aviso do Wings por mais que isto é dado como perdido. */
  stuckMs: 60 * 60_000,
  /** Um diário que falhou é tentado de novo depois disto, até `tries` vezes no dia. */
  retryMs: 60 * 60_000,
  tries: 3,
  /** Só tenta em máquina que respondeu ao monitor neste prazo. */
  seenMs: 60_000,
};

/** A última vez que o relógio passou pela hora do diário, no fuso da API. */
export function dailySlot(now: Date, hour: number): Date {
  const slot = new Date(now);
  slot.setHours(hour, 0, 0, 0);
  if (slot > now) slot.setDate(slot.getDate() - 1);
  return slot;
}

/** Segunda-feira, 0 h, da semana de `at`, no fuso da API. */
export function weekStart(at: Date): Date {
  const start = new Date(at);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return start;
}

/**
 * Faz o backup diário de cada servidor que ainda não teve o desta rodada (E2-07). Com a API
 * fora do ar na hora marcada, faz assim que voltar. O primeiro diário da semana é também
 * semanal. Um diário que falhou é tentado de novo depois de 1 h, até 3 vezes no dia.
 */
export async function dailyRound(db: Db, key: Buffer, hour: number, now: Date, log: FastifyBaseLogger) {
  const slot = dailySlot(now, hour);
  const rows = await db
    .select({ server: servers, machine: machines })
    .from(servers)
    .innerJoin(machines, eq(servers.machineId, machines.id));
  for (const { server, machine } of rows) {
    const seen = machine.lastSeenAt?.getTime() ?? 0;
    if (server.state === "installing" || Date.now() - seen > scheduleDefaults.seenMs) continue;
    const tries = await db
      .select()
      .from(serverBackups)
      .where(
        and(
          eq(serverBackups.serverId, server.id),
          eq(serverBackups.kind, "daily"),
          gte(serverBackups.createdAt, slot),
        ),
      )
      .orderBy(desc(serverBackups.createdAt));
    if (tries.some((row) => row.status !== "failed") || tries.length >= scheduleDefaults.tries) continue;
    const last = tries[0]?.createdAt.getTime();
    if (last !== undefined && now.getTime() - last < scheduleDefaults.retryMs) continue;
    const [weekly] = await db
      .select({ id: serverBackups.id })
      .from(serverBackups)
      .where(
        and(
          eq(serverBackups.serverId, server.id),
          eq(serverBackups.kind, "daily"),
          eq(serverBackups.weekly, true),
          ne(serverBackups.status, "failed"),
          gte(serverBackups.createdAt, weekStart(now)),
        ),
      )
      .limit(1);
    // Na fila do servidor: não pausa a gravação no meio de uma publicação.
    await serial(server.id, async () => {
      const [fresh] = await db.select().from(servers).where(eq(servers.id, server.id));
      if (!fresh || fresh.state === "installing") return;
      const input = { kind: "daily" as const, weekly: !weekly, createdAt: now };
      await startBackup(db, { server: fresh, machine, key }, input, log);
    }).catch((error: unknown) => {
      log.warn({ err: error, server: server.id }, "o backup diário não começou");
    });
  }
}

/**
 * Backups `creating` e restaurações `restoring` sem aviso do Wings por mais de 60 min viram
 * falha. A gravação do jogo pausada para a cópia volta.
 */
export async function sweepStuck(db: Db, key: Buffer, now: Date, log: FastifyBaseLogger) {
  const limit = new Date(now.getTime() - scheduleDefaults.stuckMs);
  const stuck = await db
    .select({ backup: serverBackups, server: servers, machine: machines })
    .from(serverBackups)
    .innerJoin(servers, eq(serverBackups.serverId, servers.id))
    .innerJoin(machines, eq(servers.machineId, machines.id))
    .where(and(eq(serverBackups.status, "creating"), lt(serverBackups.createdAt, limit)));
  for (const { backup, server, machine } of stuck) {
    await expire(db, { server, machine, key }, backup.id, log);
  }
  const lost = await db
    .update(serverBackups)
    .set({ restoreStatus: "failed", restoreFinishedAt: now })
    .where(and(eq(serverBackups.restoreStatus, "restoring"), lt(serverBackups.restoreStartedAt, limit)))
    .returning({ id: serverBackups.id });
  for (const { id } of lost) log.warn({ backup: id }, "restauração sem aviso do Wings em 60 min");
}

/** Roda a agenda dos backups a cada minuto, sem sobrepor rodadas. Devolve a função que para. */
export function startBackupSchedule(db: Db, config: Config, key: Buffer, log: FastifyBaseLogger) {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const round = async () => {
    try {
      const now = new Date();
      await sweepStuck(db, key, now, log);
      await dailyRound(db, key, config.backupDailyHour, now, log);
    } catch (error) {
      log.warn({ err: error }, "não deu para conferir os backups nesta rodada");
    }
    if (!stopped) timer = setTimeout(round, scheduleDefaults.intervalMs);
  };
  // A primeira rodada espera um intervalo: o monitor das máquinas confere o Wings antes.
  timer = setTimeout(round, scheduleDefaults.intervalMs);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
