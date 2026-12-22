import { eq } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db/client.js";
import { machines } from "../db/schema.js";
import { decryptSecret } from "./secret-box.js";

type Machine = typeof machines.$inferSelect;

/** De quanto em quanto tempo o painel pergunta a cada Wings se ele está de pé. */
export const CHECK_INTERVAL_MS = 10_000;
const REQUEST_TIMEOUT_MS = 5_000;
const MB = 1024 * 1024;

/**
 * O Wings desta máquina (nome de container, sem ponto, ou 127.x) fala HTTP pela rede interna do
 * Docker. Qualquer outro endereço é de outra máquina e só fala HTTPS, com o certificado conferido.
 */
export function wingsUsesTls(host: string): boolean {
  return !/^[A-Za-z0-9-]+$/.test(host) && !/^127\.\d+\.\d+\.\d+$/.test(host);
}

export function wingsUrl(machine: Pick<Machine, "wingsHost" | "wingsPort">, path: string): string {
  const host = machine.wingsHost.includes(":") ? `[${machine.wingsHost}]` : machine.wingsHost;
  return `${wingsUsesTls(machine.wingsHost) ? "https" : "http"}://${host}:${machine.wingsPort}${path}`;
}

async function getJson(url: string, token: string): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Wings respondeu HTTP ${response.status}`);
  const body: unknown = await response.json();
  if (typeof body !== "object" || body === null) throw new Error("Wings respondeu algo que não é JSON");
  return body as Record<string, unknown>;
}

const toMb = (value: unknown) => (typeof value === "number" && value >= 0 ? Math.floor(value / MB) : null);

/** Pergunta ao Wings se ele está de pé. Se responder, grava a hora e os números da máquina. */
export async function checkMachine(db: Db, key: Buffer, machine: Machine): Promise<void> {
  const token = decryptSecret(key, machine.tokenEncrypted, machine.tokenId);
  const system = await getJson(wingsUrl(machine, "/api/system"), token);
  if (typeof system.version !== "string" || !system.version) throw new Error("Wings sem versão");
  const usage = await getJson(wingsUrl(machine, "/api/system/utilization"), token);
  const diskTotal = typeof usage.disk_total === "number" ? usage.disk_total : null;
  const diskUsed = typeof usage.disk_used === "number" ? usage.disk_used : null;
  await db
    .update(machines)
    .set({
      lastSeenAt: new Date(),
      wingsVersion: system.version.slice(0, 64),
      memoryTotalMb: toMb(usage.memory_total),
      diskFreeMb: diskTotal !== null && diskUsed !== null ? toMb(diskTotal - diskUsed) : null,
    })
    .where(eq(machines.id, machine.id));
}

export async function checkAllMachines(db: Db, key: Buffer, log?: FastifyBaseLogger): Promise<void> {
  const rows = await db.select().from(machines);
  await Promise.all(
    rows.map((machine) =>
      checkMachine(db, key, machine).catch(() => {
        log?.debug({ machine: machine.name }, "Wings não respondeu");
      }),
    ),
  );
}

/** Confere todas as máquinas a cada 10 s, sem sobrepor rodadas. Devolve a função que para. */
export function startMachineMonitor(db: Db, key: Buffer, log: FastifyBaseLogger): () => void {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const round = async () => {
    try {
      await checkAllMachines(db, key, log);
    } catch {
      log.warn("não deu para conferir as máquinas nesta rodada");
    }
    if (!stopped) timer = setTimeout(round, CHECK_INTERVAL_MS);
  };
  void round();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
