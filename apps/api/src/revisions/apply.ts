import { and, eq } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db/client.js";
import { type machines, type RevisionConfig, serverRevisions, servers } from "../db/schema.js";
import { type WingsCall, WingsRejected, WingsUnavailable, wingsFetch } from "../servers/wings.js";
import { compare } from "./compare.js";
import { mergeProperties, parseProperties } from "./properties.js";
import { openSecrets, type RevisionRow, revisionContext, serial } from "./store.js";

type ServerRow = typeof servers.$inferSelect;
type MachineRow = typeof machines.$inferSelect;

/** O que aconteceu no servidor ao aplicar (o `applied` da resposta de Publicar). */
export type Applied = "next_start" | "live" | "restarted" | "reinstalling";

/** A revisão existe, mas a máquina não aceitou aplicar. `appliedRevision` fica na anterior. */
export class ApplyFailed extends Error {}

export interface ApplyTarget {
  server: ServerRow;
  machine: MachineRow;
  key: Buffer;
}

export interface ApplyOptions {
  /** Intervalo e prazo para o servidor desligar antes da troca do jar. */
  pollMs?: number;
  stopTimeoutMs?: number;
}

const ON = new Set(["starting", "running", "stopping"]);

/** Colunas do servidor que vêm da revisão. */
const columnsOf = (config: RevisionConfig) => ({
  minecraftVersion: config.minecraftVersion,
  paperBuild: config.paperBuild,
  jarUrl: config.jarUrl,
  jarSha256: config.jarSha256,
  image: config.image,
  memoryMb: config.memoryMb,
  cpuPercent: config.cpuPercent,
  diskMb: config.diskMb,
});

function wings({ server, machine, key }: ApplyTarget) {
  return (path: string, call?: WingsCall) =>
    wingsFetch(machine, key, `/api/servers/${server.id}${path}`, call);
}

async function liveState(target: ApplyTarget): Promise<string> {
  const body = (await (await wings(target)("")).json()) as { state?: unknown };
  return typeof body.state === "string" ? body.state : "offline";
}

const power = (target: ApplyTarget, action: "start" | "stop" | "restart") =>
  wings(target)("/power", { method: "POST", json: { action } });

const FILE = new URLSearchParams({ file: "/server.properties" });
const secretsOf = ({ server, key }: ApplyTarget, row: RevisionRow) =>
  openSecrets(key, row.secretsEncrypted, revisionContext(server.id, row.number));

/** O server.properties da máquina; vazio se não existe. */
async function readProperties(target: ApplyTarget) {
  try {
    return await (await wings(target)(`/files/contents?${FILE}`)).text();
  } catch (error) {
    if (error instanceof WingsRejected && error.status === 404) return "";
    throw error;
  }
}

/**
 * Deixa no server.properties da máquina as chaves e senhas de `to`, comparando com o que está
 * no disco. Só reescreve as linhas que mudam; comentários, as chaves que o painel controla e as
 * que a revisão não conhece ficam. Guarda em `undo` o texto de antes, lê de novo e confere.
 */
async function writeProperties(target: ApplyTarget, from: RevisionRow, to: RevisionRow, undo: Undo = {}) {
  const text = await readProperties(target);
  const current = parseProperties(text);
  const wanted = { ...to.config.properties, ...secretsOf(target, to) };
  const set = Object.fromEntries(Object.entries(wanted).filter(([name, value]) => current[name] !== value));
  const remove = [...Object.keys(from.config.properties), ...Object.keys(secretsOf(target, from))].filter(
    (name) => !(name in wanted) && name in current,
  );
  if (!Object.keys(set).length && !remove.length) return false;
  undo.text = text;
  await wings(target)(`/files/write?${FILE}`, { method: "POST", body: mergeProperties(text, set, remove) });
  const after = parseProperties(await readProperties(target));
  const ok = Object.entries(wanted).every(([name, value]) => after[name] === value);
  if (!ok || remove.some((name) => name in after)) {
    throw new ApplyFailed(`O server.properties não ficou como a revisão ${to.number}.`);
  }
  return true;
}

type Undo = { text?: string };

/** Põe de volta o server.properties de antes e confere; devolve se deu certo. */
async function restoreProperties(target: ApplyTarget, text: string) {
  try {
    await wings(target)(`/files/write?${FILE}`, { method: "POST", body: text });
    return (await readProperties(target)) === text;
  } catch {
    return false;
  }
}

async function waitOffline(target: ApplyTarget, { pollMs = 1000, stopTimeoutMs = 90_000 }: ApplyOptions) {
  const until = Date.now() + stopTimeoutMs;
  while ((await liveState(target)) !== "offline") {
    if (Date.now() > until) throw new ApplyFailed("O servidor não desligou a tempo.");
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/**
 * Leva o servidor da revisão aplicada `from` para `to`. Rode dentro de `serial`.
 *
 * As colunas do servidor passam a ser as de `to` (o Wings lê delas), o server.properties é
 * atualizado e o Wings recebe o que mudou: limites na hora, reinício se o servidor estiver
 * ligado, ou a troca do jar (desliga salvando o mundo e reinstala sem apagar os arquivos).
 */
export async function applyRevision(
  db: Db,
  target: ApplyTarget,
  from: RevisionRow,
  to: RevisionRow,
  options: ApplyOptions = {},
): Promise<Applied> {
  const { server } = target;
  const call = wings(target);
  const { needs: changed } = compare(from.config, secretsOf(target, from), to.config, secretsOf(target, to));
  const byId = eq(servers.id, server.id);
  await db.update(servers).set(columnsOf(to.config)).where(byId);
  const undo: Undo = {};
  try {
    // Confere o arquivo mesmo sem mudança na revisão: uma falha antes pode ter deixado outro.
    const wrote = await writeProperties(target, from, to, undo);
    const needs = wrote && (changed === "nothing" || changed === "live") ? "restart" : changed;
    await call("/sync", { method: "POST" });
    let applied: Applied = "live";
    if (needs === "restart") {
      const on = ON.has(await liveState(target));
      if (on) await power(target, "restart");
      applied = on ? "restarted" : "next_start";
    }
    if (needs === "reinstall") {
      const on = (await liveState(target)) !== "offline";
      if (on) {
        await power(target, "stop");
        await waitOffline(target, options);
      }
      await db
        .update(servers)
        .set({ state: "installing", pendingRevision: to.number, startAfterInstall: on })
        .where(byId);
      try {
        await call("/reinstall", { method: "POST" });
      } catch (error) {
        await db
          .update(servers)
          .set({ state: "offline", pendingRevision: null, startAfterInstall: false })
          .where(byId);
        throw error;
      }
      return "reinstalling";
    }
    await db.update(servers).set({ appliedRevision: to.number }).where(byId);
    return applied;
  } catch (error) {
    // O que o Wings não recebeu volta a ser a revisão aplicada; tentar de novo refaz tudo.
    await db.update(servers).set(columnsOf(from.config)).where(byId);
    const back = undo.text === undefined || (await restoreProperties(target, undo.text));
    const stale = back ? "" : ` O server.properties não voltou para a revisão ${from.number}.`;
    if (error instanceof WingsUnavailable || error instanceof WingsRejected || error instanceof ApplyFailed) {
      throw new ApplyFailed(`${error.message}${stale}`, { cause: error });
    }
    throw error;
  }
}

async function revision(db: Db, serverId: string, number: number) {
  const [row] = await db
    .select()
    .from(serverRevisions)
    .where(and(eq(serverRevisions.serverId, serverId), eq(serverRevisions.number, number)))
    .limit(1);
  return row;
}

/**
 * A troca do jar terminou (ou foi interrompida). Deu certo: a revisão pendente vira a aplicada.
 * Falhou: a instalação baixa o jar à parte e confere o SHA-256 antes de trocar, então o jar
 * antigo ficou; as colunas e o server.properties voltam para a revisão aplicada.
 * Em ambos, liga de novo se o servidor estava ligado ao publicar (depois de responder ao Wings).
 */
export function finishReinstall(db: Db, target: ApplyTarget, successful: boolean, log: FastifyBaseLogger) {
  // Na fila do servidor, com a linha lida de novo: não cruza com uma publicação.
  return serial(target.server.id, async () => {
    const [server] = await db.select().from(servers).where(eq(servers.id, target.server.id));
    if (server) await finish(db, { ...target, server }, successful, log);
  });
}

async function finish(db: Db, target: ApplyTarget, successful: boolean, log: FastifyBaseLogger) {
  const { server } = target;
  const pending = server.pendingRevision;
  if (pending === null) return;
  const byId = eq(servers.id, server.id);
  const done = { state: "offline" as const, pendingRevision: null, startAfterInstall: false };
  if (successful) {
    await db
      .update(servers)
      .set({ ...done, appliedRevision: pending })
      .where(byId);
  } else {
    const [applied, wanted] = await Promise.all([
      server.appliedRevision === null ? undefined : revision(db, server.id, server.appliedRevision),
      revision(db, server.id, pending),
    ]);
    await db
      .update(servers)
      .set({ ...done, ...(applied ? columnsOf(applied.config) : {}) })
      .where(byId);
    if (applied && wanted) {
      try {
        await writeProperties(target, wanted, applied);
      } catch (error) {
        log.warn({ err: error, server: server.id }, "server.properties não voltou para a revisão aplicada");
      }
    }
  }
  if (server.startAfterInstall) void startWhenFree(target, log);
}

/**
 * Liga o servidor depois da troca do jar. O Wings só sai de "instalando" depois de receber a
 * resposta do aviso de instalação, e até lá aceita o pedido de ligar mas não liga. Por isso
 * pede de novo enquanto o servidor seguir desligado, por até 30 segundos.
 */
async function startWhenFree(target: ApplyTarget, log: FastifyBaseLogger, pollMs = 500, tries = 60) {
  for (let attempt = 0; attempt < tries; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    try {
      if ((await liveState(target)) !== "offline") return;
      await power(target, "start");
    } catch (error) {
      log.debug({ err: error, server: target.server.id }, "Wings ainda não ligou o servidor");
    }
  }
  log.warn({ server: target.server.id }, "não deu para ligar o servidor depois da troca do jar");
}
