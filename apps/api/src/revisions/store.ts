import { and, desc, eq, isNull } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { machines, type RevisionConfig, serverRevisions, servers } from "../db/schema.js";
import { decryptSecret, encryptSecret } from "../machines/secret-box.js";
import { WingsRejected, WingsUnavailable, wingsFetch } from "../servers/wings.js";
import type { RevisionRepos } from "./git.js";
import { splitProperties } from "./properties.js";

type ServerRow = typeof servers.$inferSelect;
type MachineRow = typeof machines.$inferSelect;
export type RevisionRow = typeof serverRevisions.$inferSelect;
export type Secrets = Record<string, string>;

/** O servidor ainda está instalando: não dá para ler o server.properties dele. */
export class Installing extends Error {}

const queues = new Map<string, Promise<unknown>>();
/** Uma mudança de revisão por vez em cada servidor: o número e o commit seguem em ordem. */
export function serial<T>(serverId: string, run: () => Promise<T>): Promise<T> {
  const key = serverId.toLowerCase();
  const result = (queues.get(key) ?? Promise.resolve()).then(run);
  const tail = result.catch(() => {});
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return result;
}

// O contexto entra como dado autenticado: senhas copiadas para outra linha não decifram.
export const revisionContext = (serverId: string, number: number) => `revisao:${serverId}:${number}`;
export const draftContext = (serverId: string) => `rascunho:${serverId}`;

export function sealSecrets(key: Buffer, secrets: Secrets, context: string): string | null {
  return Object.keys(secrets).length ? encryptSecret(key, JSON.stringify(secrets), context) : null;
}

export function openSecrets(key: Buffer, box: string | null, context: string): Secrets {
  return box ? (JSON.parse(decryptSecret(key, box, context)) as Secrets) : {};
}

export async function latestRevision(db: Db, serverId: string): Promise<RevisionRow | undefined> {
  const [row] = await db
    .select()
    .from(serverRevisions)
    .where(eq(serverRevisions.serverId, serverId))
    .orderBy(desc(serverRevisions.number))
    .limit(1);
  return row;
}

export interface NewRevision {
  config: RevisionConfig;
  secrets: Secrets;
  authorId: string | null;
  authorName: string | null;
  note: string | null;
  restoredFrom: number | null;
  /** Assunto do commit. */
  message: string;
}

/** Cria a revisão seguinte: commit no git, depois a linha no banco. Rode dentro de `serial`. */
export async function addRevision(
  db: Db,
  repos: RevisionRepos,
  key: Buffer,
  serverId: string,
  input: NewRevision,
) {
  const last = await latestRevision(db, serverId);
  const number = (last?.number ?? 0) + 1;
  const commit = await repos.commit(serverId, last?.commit ?? null, {
    number,
    config: input.config,
    secretKeys: Object.keys(input.secrets).sort(),
    author: input.authorName,
    message: input.message,
  });
  try {
    const [row] = await db
      .insert(serverRevisions)
      .values({
        serverId,
        number,
        config: input.config,
        secretsEncrypted: sealSecrets(key, input.secrets, revisionContext(serverId, number)),
        commit,
        authorId: input.authorId,
        authorName: input.authorName,
        note: input.note,
        restoredFrom: input.restoredFrom,
      })
      .returning();
    if (!row) throw new Error("revisão não gravada");
    return row;
  } catch (error) {
    // O banco não gravou: o commit sai do git (se falhar, o próximo commit volta ao do banco).
    await repos.undo(serverId, last?.commit ?? null).catch(() => {});
    throw error;
  }
}

/** Configuração que o servidor tem hoje nas colunas, sem o server.properties. */
export function configOf(server: ServerRow): RevisionConfig {
  return {
    minecraftVersion: server.minecraftVersion,
    paperBuild: server.paperBuild,
    jarUrl: server.jarUrl,
    jarSha256: server.jarSha256,
    image: server.image,
    memoryMb: server.memoryMb,
    cpuPercent: server.cpuPercent,
    diskMb: server.diskMb,
    properties: {},
    plugins: [],
  };
}

/**
 * Servidor sem revisões ganha a revisão 1 a partir do estado atual: as colunas e o
 * server.properties lido da máquina (sem as chaves que o painel controla; senhas à parte).
 */
export function ensureRevisions(
  db: Db,
  config: Config,
  repos: RevisionRepos,
  server: ServerRow,
  machine: MachineRow,
): Promise<RevisionRow> {
  return serial(server.id, async () => {
    const last = await latestRevision(db, server.id);
    if (last) return last;
    if (server.state === "installing") throw new Installing();
    const key = config.secretKey;
    if (!key) throw new WingsUnavailable("SECRET_KEY não definida");
    let text = "";
    try {
      const file = new URLSearchParams({ file: "/server.properties" });
      text = await (
        await wingsFetch(machine, key, `/api/servers/${server.id}/files/contents?${file}`)
      ).text();
    } catch (error) {
      if (error instanceof WingsRejected && error.status === 409) throw new Installing();
      if (!(error instanceof WingsRejected && error.status === 404)) throw error;
    }
    const { properties, secrets } = splitProperties(text);
    const row = await addRevision(db, repos, key, server.id, {
      config: { ...configOf(server), properties },
      secrets,
      authorId: null,
      authorName: null,
      note: "Estado do servidor ao ativar as revisões",
      restoredFrom: null,
      message: "estado do servidor ao ativar as revisões",
    });
    await db.update(servers).set({ appliedRevision: row.number }).where(eq(servers.id, server.id));
    return row;
  });
}

/** Ao subir a API: cada servidor que ainda não tem revisão ganha a revisão 1. */
export async function bootstrapRevisions(
  db: Db,
  config: Config,
  repos: RevisionRepos,
  log: FastifyBaseLogger,
) {
  const pending = await db
    .select({ server: servers, machine: machines })
    .from(servers)
    .innerJoin(machines, eq(servers.machineId, machines.id))
    .leftJoin(serverRevisions, and(eq(serverRevisions.serverId, servers.id), eq(serverRevisions.number, 1)))
    .where(isNull(serverRevisions.serverId));
  for (const { server, machine } of pending) {
    try {
      await ensureRevisions(db, config, repos, server, machine);
    } catch (error) {
      // Máquina fora do ar ou instalando: a revisão 1 sai no primeiro acesso às configurações.
      log.warn({ err: error, server: server.id }, "revisão 1 adiada");
    }
  }
}
