import { and, eq } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db/client.js";
import { type machines, type RevisionConfig, serverRevisions, servers } from "../db/schema.js";
import { type WingsCall, WingsRejected, WingsUnavailable, wingsFetch } from "../servers/wings.js";
import { compare, heavier, type Needs } from "./compare.js";
import { mergeProperties, parseProperties } from "./properties.js";
import { openSecrets, type RevisionRow, revisionContext, serial } from "./store.js";

type ServerRow = typeof servers.$inferSelect;
type MachineRow = typeof machines.$inferSelect;

/** O que aconteceu no servidor ao aplicar (o `applied` da resposta de Publicar). */
export type Applied = "next_start" | "live" | "restarted" | "reinstalling";

/** A revisão existe, mas a máquina não aceitou aplicar. `appliedRevision` fica na anterior. */
export class ApplyFailed extends Error {}
/** O arquivo da máquina mudou e aplicar faria mais que o confirmado: nada foi aplicado. */
export class EffectChanged extends ApplyFailed {}

export interface ApplyTarget {
  server: ServerRow;
  machine: MachineRow;
  key: Buffer;
}

export interface ApplyOptions {
  /** Intervalo das consultas ao Wings e prazos para desligar (troca do jar) e reiniciar. */
  pollMs?: number;
  stopTimeoutMs?: number;
  restartTimeoutMs?: number;
  /** O efeito que o dono confirmou: se aplicar pedir mais, nada muda (`EffectChanged`). */
  allowed?: Needs;
}

/** Prazos padrão; os testes encurtam. O Paper leva de segundos a um minuto para ligar. */
export const applyDefaults: Required<Omit<ApplyOptions, "allowed">> = {
  pollMs: 1000,
  stopTimeoutMs: 90_000,
  restartTimeoutMs: 180_000,
};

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

/** Estado do servidor no Wings e há quantos ms o processo está ligado (null se não veio). */
async function live(target: ApplyTarget) {
  const body = (await (await wings(target)("")).json()) as {
    state?: unknown;
    utilization?: { uptime?: unknown };
  };
  const uptime = body.utilization?.uptime;
  return {
    state: typeof body.state === "string" ? body.state : "offline",
    uptime: typeof uptime === "number" ? uptime : null,
  };
}
const liveState = async (target: ApplyTarget) => (await live(target)).state;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

/** Chaves e senhas que alguma revisão do servidor já teve: no arquivo, o painel cuida delas. */
async function knownKeys(db: Db, target: ApplyTarget) {
  const rows = await db.select().from(serverRevisions).where(eq(serverRevisions.serverId, target.server.id));
  const keys = rows.flatMap((row) => [
    ...Object.keys(row.config.properties),
    ...Object.keys(secretsOf(target, row)),
  ]);
  return [...new Set(keys)];
}

/**
 * Deixa no server.properties da máquina as chaves e senhas de `to`, comparando com o que está
 * no disco. Só reescreve as linhas que mudam; sai do arquivo a chave conhecida (`known`) que `to`
 * não tem, mesmo que tenha ficado de uma tentativa que falhou. Comentários, as chaves que o
 * painel controla e as que nenhuma revisão conhece ficam. Guarda em `undo` o texto de antes,
 * lê de novo e confere: nenhuma chave diferente e nenhuma a mais.
 */
async function writeProperties(
  target: ApplyTarget,
  known: string[],
  to: RevisionRow,
  undo: Undo = {},
  read?: string,
) {
  const text = read ?? (await readProperties(target));
  const wanted = { ...to.config.properties, ...secretsOf(target, to) };
  const { set, remove } = plan(text, known, wanted);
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

/** O que muda no arquivo `text` para ele ficar com `wanted` e sem as chaves conhecidas a mais. */
function plan(text: string, known: string[], wanted: Record<string, string>) {
  const current = parseProperties(text);
  const set = Object.fromEntries(Object.entries(wanted).filter(([name, value]) => current[name] !== value));
  return { set, remove: known.filter((name) => !(name in wanted) && name in current) };
}

/** Reescrever o server.properties reinicia o servidor, mesmo que a revisão só mude CPU ou disco. */
export const withRewrite = (needs: Needs, rewrites: boolean): Needs =>
  rewrites && (needs === "nothing" || needs === "live") ? "restart" : needs;

/**
 * Aplicar estas chaves e senhas vai reescrever o server.properties da máquina? Lê o arquivo como
 * aplicar lê, para a prévia prometer o mesmo efeito. null se a máquina não respondeu.
 */
export async function rewritesProperties(
  db: Db,
  target: ApplyTarget,
  properties: Record<string, string>,
  secrets: Record<string, string>,
) {
  try {
    const text = await readProperties(target);
    const { set, remove } = plan(text, await knownKeys(db, target), { ...properties, ...secrets });
    return Object.keys(set).length > 0 || remove.length > 0;
  } catch (error) {
    if (error instanceof WingsUnavailable || error instanceof WingsRejected) return null;
    throw error;
  }
}

/** Põe de volta o server.properties de antes e confere; devolve se deu certo. */
async function restoreProperties(target: ApplyTarget, text: string) {
  try {
    await wings(target)(`/files/write?${FILE}`, { method: "POST", body: text });
    return (await readProperties(target)) === text;
  } catch {
    return false;
  }
}

async function waitOffline(target: ApplyTarget, options: ApplyOptions) {
  const { pollMs, stopTimeoutMs } = { ...applyDefaults, ...options };
  const until = Date.now() + stopTimeoutMs;
  while ((await liveState(target)) !== "offline") {
    if (Date.now() > until) throw new ApplyFailed("O servidor não desligou a tempo.");
    await sleep(pollMs);
  }
}

/**
 * Reinicia o servidor ligado e só volta quando ele ligou de novo, com a configuração nova.
 * O Wings faz uma ação de energia por vez e descarta a que chega no meio de outra, mesmo
 * respondendo 202. Por isso espera o servidor terminar de ligar ou desligar antes de pedir e,
 * depois, confere que ele passou por outro estado ou está ligado há menos tempo que o pedido.
 * Desligado, a configuração vale na próxima vez que ligar.
 */
async function restart(target: ApplyTarget, options: ApplyOptions): Promise<Applied> {
  const { pollMs, restartTimeoutMs } = { ...applyDefaults, ...options };
  const until = Date.now() + restartTimeoutMs;
  const waitFor = async (done: (now: Awaited<ReturnType<typeof live>>) => boolean) => {
    for (let now = await live(target); !done(now); now = await live(target)) {
      if (Date.now() > until) throw new ApplyFailed("O servidor não terminou de reiniciar a tempo.");
      await sleep(pollMs);
    }
  };
  let state = "";
  await waitFor((now) => {
    state = now.state;
    return state === "running" || state === "offline";
  });
  if (state === "offline") return "next_start";
  const asked = Date.now();
  await power(target, "restart");
  let left = false;
  await waitFor(({ state, uptime }) => {
    if (state !== "running") left = true;
    return state === "running" && (left || (uptime !== null && uptime <= Date.now() - asked));
  });
  return "restarted";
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
  const undo: Undo = {};
  try {
    // Confere o arquivo mesmo sem mudança na revisão: uma falha antes pode ter deixado outro.
    // Ele é lido antes de mudar qualquer coisa: sem a leitura, ou com um efeito mais forte que o
    // confirmado, nada muda no servidor.
    const known = await knownKeys(db, target);
    const text = await readProperties(target);
    const { set, remove } = plan(text, known, { ...to.config.properties, ...secretsOf(target, to) });
    const needs = withRewrite(changed, Object.keys(set).length > 0 || remove.length > 0);
    if (options.allowed && heavier(needs, options.allowed)) {
      throw new EffectChanged(`A revisão ${to.number} pede ${needs}; o confirmado foi ${options.allowed}.`);
    }
    await db.update(servers).set(columnsOf(to.config)).where(byId);
    await writeProperties(target, known, to, undo, text);
    await call("/sync", { method: "POST" });
    const applied: Applied = needs === "restart" ? await restart(target, options) : "live";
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
 * Grava de novo no server.properties as chaves e senhas da revisão aplicada, lendo o servidor
 * do banco. Usado depois de restaurar um backup, que traz o arquivo de quando foi feito.
 * Rode dentro de `serial`. Falha com `ApplyFailed` ou um erro do Wings.
 */
export async function rewriteApplied(db: Db, target: ApplyTarget) {
  const [server] = await db.select().from(servers).where(eq(servers.id, target.server.id));
  if (!server || server.appliedRevision === null) return false;
  const applied = await revision(db, server.id, server.appliedRevision);
  if (!applied) return false;
  const now = { ...target, server };
  return writeProperties(now, await knownKeys(db, now), applied);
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
    const applied =
      server.appliedRevision === null ? undefined : await revision(db, server.id, server.appliedRevision);
    await db
      .update(servers)
      .set({ ...done, ...(applied ? columnsOf(applied.config) : {}) })
      .where(byId);
    if (applied) {
      try {
        await writeProperties(target, await knownKeys(db, target), applied);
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
