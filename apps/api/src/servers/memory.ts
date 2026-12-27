import { and, eq, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "../db/client.js";
import { machines, serverRevisions, servers } from "../db/schema.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** A revisão que está no servidor, para somar a memória que ele ainda segura. */
export const applied = alias(serverRevisions, "applied");
export const withApplied = and(eq(applied.serverId, servers.id), eq(applied.number, servers.appliedRevision));

/**
 * A memória que um servidor segura na máquina: o maior entre o limite das colunas e o da revisão
 * aplicada. Ao reduzir, a memória de antes só sai quando a revisão nova chega ao servidor (também
 * depois da troca do jar): se a aplicação falhar e ela voltar, não foi dada a outro servidor.
 */
export const heldMb = sql<number>`greatest(${servers.memoryMb}, (${applied.config}->>'memoryMb')::int)`;

/** Memória que os servidores da máquina seguram, sem contar `exceptId`. */
export async function reservedOn(db: Pick<Db, "select">, machineId: string, exceptId?: string) {
  const [row] = await db
    .select({ total: sql<number>`coalesce(sum(${heldMb}), 0)`.mapWith(Number) })
    .from(servers)
    .leftJoin(applied, withApplied)
    .where(and(eq(servers.machineId, machineId), exceptId ? ne(servers.id, exceptId) : undefined));
  return row?.total ?? 0;
}

/**
 * Trava a máquina até o fim de `run` e diz se cabem mais `memoryMb` nela: criar, publicar, voltar
 * e repetir passam por aqui, um de cada vez, e não contam a mesma memória livre.
 */
export function withMachineLocked<T>(
  db: Db,
  machineId: string,
  memoryMb: number,
  exceptId: string | undefined,
  run: (tx: Tx) => Promise<T>,
): Promise<T | "sem_memoria"> {
  return db.transaction(async (tx) => {
    const [machine] = await tx.select().from(machines).where(eq(machines.id, machineId)).for("update");
    const total = machine?.memoryTotalMb;
    if (total != null && (await reservedOn(tx, machineId, exceptId)) + memoryMb > total) return "sem_memoria";
    return run(tx);
  });
}
