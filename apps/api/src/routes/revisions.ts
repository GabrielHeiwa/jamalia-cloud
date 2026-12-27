import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { type TSchema, Type } from "@sinclair/typebox";
import { and, desc, eq } from "drizzle-orm";
import type { FastifyReply } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { machines, type RevisionConfig, serverDrafts, serverRevisions, servers } from "../db/schema.js";
import { rewritesProperties, withRewrite } from "../revisions/apply.js";
import { type Comparison as Compared, compare, fingerprint, withPending } from "../revisions/compare.js";
import { HistoryUnavailable, RevisionRepos } from "../revisions/git.js";
import {
  ensureRevisions,
  Installing,
  openSecrets,
  type RevisionRow,
  revisionContext,
  type Secrets,
} from "../revisions/store.js";
import { WingsRejected, WingsUnavailable } from "../servers/wings.js";
import { requireUser } from "./auth.js";
import { apiError, ErrorBody } from "./errors.js";
import { machineDown } from "./servers.js";

export const Nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()]);
const Params = Type.Object({ serverId: Type.String({ format: "uuid" }) });
const RevisionParams = Type.Object({
  serverId: Type.String({ format: "uuid" }),
  number: Type.Integer({ minimum: 1 }),
});
export const ServerConfig = Type.Object({
  minecraftVersion: Type.String(),
  paperBuild: Type.Integer(),
  memoryMb: Type.Integer(),
  cpuPercent: Nullable(Type.Integer()),
  diskMb: Nullable(Type.Integer()),
  properties: Type.Record(Type.String(), Type.String()),
  secretKeys: Type.Array(Type.String()),
  plugins: Type.Array(
    Type.Object({
      name: Type.String(),
      version: Type.String(),
      source: Type.Optional(Type.String()),
      sha256: Type.Optional(Type.String()),
    }),
  ),
});
export const RevisionSummary = Type.Object({
  number: Type.Integer(),
  createdAt: Type.String(),
  author: Nullable(Type.String()),
  note: Nullable(Type.String()),
  restoredFrom: Nullable(Type.Integer()),
  commit: Type.String(),
});
const Value = Type.Union([Type.String(), Type.Integer(), Type.Null()]);
export const Comparison = Type.Object({
  changes: Type.Array(
    Type.Object({
      kind: Type.Union([Type.Literal("setting"), Type.Literal("property"), Type.Literal("secret")]),
      key: Type.String(),
      change: Type.Union([Type.Literal("added"), Type.Literal("removed"), Type.Literal("changed")]),
      from: Type.Optional(Value),
      to: Type.Optional(Value),
    }),
  ),
  needs: Type.Union([
    Type.Literal("nothing"),
    Type.Literal("live"),
    Type.Literal("restart"),
    Type.Literal("reinstall"),
  ]),
  reasons: Type.Array(Type.String()),
  downgrade: Type.Boolean(),
});
export const Preview = Type.Intersect([
  Comparison,
  Type.Object({ baseRevision: Type.Integer(), version: Type.String() }),
]);
const Errors = { 401: ErrorBody, 404: ErrorBody, 409: ErrorBody, 502: ErrorBody, 503: ErrorBody };

/** O que a tela vê de uma configuração: sem a URL e a imagem internas e sem o valor das senhas. */
export function publicConfig(config: RevisionConfig, secrets: Secrets) {
  return {
    minecraftVersion: config.minecraftVersion,
    paperBuild: config.paperBuild,
    memoryMb: config.memoryMb,
    cpuPercent: config.cpuPercent,
    diskMb: config.diskMb,
    properties: config.properties,
    secretKeys: Object.keys(secrets).sort(),
    plugins: config.plugins,
  };
}

/** O git das revisões falhou: nada foi gravado e dá para tentar de novo. */
export function historyDown(reply: FastifyReply, error: unknown) {
  reply.log.error({ err: error }, "o git das revisões falhou");
  return apiError(reply, 503, "historico_indisponivel", "Não deu para gravar o histórico. Tente de novo.");
}

export const summary = (row: RevisionRow) => ({
  number: row.number,
  createdAt: row.createdAt.toISOString(),
  author: row.authorName,
  note: row.note,
  restoredFrom: row.restoredFrom,
  commit: row.commit,
});

/**
 * O que levar o servidor para `to` faz: as mudanças contam da revisão atual e o efeito também
 * da revisão aplicada, se a última publicação não chegou ao servidor.
 */
export async function effectOf(
  db: Db,
  key: Buffer,
  { server, current }: Pick<RevisionTarget, "server" | "current">,
  to: RevisionConfig,
  toSecrets: Secrets,
): Promise<Compared> {
  const open = (row: RevisionRow) =>
    openSecrets(key, row.secretsEncrypted, revisionContext(row.serverId, row.number));
  const direct = compare(current.config, open(current), to, toSecrets);
  const appliedNumber = server.appliedRevision;
  if (appliedNumber === null || appliedNumber === current.number) return direct;
  const [applied] = await db
    .select()
    .from(serverRevisions)
    .where(and(eq(serverRevisions.serverId, server.id), eq(serverRevisions.number, appliedNumber)));
  if (!applied) return direct;
  const pending = compare(applied.config, open(applied), to, toSecrets);
  return withPending(direct, pending, appliedNumber, current.number);
}

const REWRITE =
  "O server.properties da máquina está diferente do que a revisão pede: o painel reescreve o arquivo e o servidor reinicia.";
const UNREAD =
  "Não deu para ler o server.properties da máquina agora: se ele estiver diferente do que a revisão pede, o servidor também reinicia.";

/** Na confirmação, a máquina não respondeu à leitura do server.properties: nada é feito. */
export class Unread extends Error {}

/**
 * Soma ao efeito o server.properties da máquina, porque aplicar reescreve o arquivo que estiver
 * diferente e reinicia o servidor. `strict` (confirmar): sem a leitura, `Unread`. `always`: lê
 * mesmo sem mudanças (aplicar de novo); senão não há o que aplicar e publicar recusa.
 */
export async function withDisk(
  db: Db,
  target: RevisionTarget,
  effect: Compared,
  to: RevisionConfig,
  toSecrets: Secrets,
  { strict = false, always = false } = {},
): Promise<Compared> {
  // Reiniciar ou trocar o jar já está no efeito: o arquivo não muda o que a prévia promete.
  const promises = effect.needs === "nothing" || effect.needs === "live";
  if (!promises || (!always && effect.changes.length === 0)) return effect;
  const rewrites = await rewritesProperties(db, target, to.properties, toSecrets);
  if (rewrites === null && strict) throw new Unread("o server.properties não pôde ser lido");
  const reason = rewrites ? REWRITE : rewrites === null ? UNREAD : null;
  const needs = withRewrite(effect.needs, rewrites === true);
  return reason ? { ...effect, needs, reasons: [...effect.reasons, reason] } : effect;
}

/**
 * A prévia inteira, com o arquivo da máquina. A `version` junta a de `base` com o efeito: se o
 * disco mudar o efeito depois da prévia, publicar e voltar recusam.
 */
export async function previewOf(
  db: Db,
  target: RevisionTarget,
  to: RevisionConfig,
  toSecrets: Secrets,
  base: string,
  strict = false,
) {
  const direct = await effectOf(db, target.key, target, to, toSecrets);
  const effect = await withDisk(db, target, direct, to, toSecrets, { strict });
  return { ...effect, baseRevision: target.current.number, version: fingerprint(base, effect.needs) };
}

/** Versão da prévia de voltar: muda se outra revisão for criada ou aplicada, ou se o rascunho for salvo. */
export const restoreVersion = async (db: Db, to: number, current: RevisionRow, applied: number | null) => {
  const [draft] = await db.select().from(serverDrafts).where(eq(serverDrafts.serverId, current.serverId));
  return fingerprint("voltar", to, current.number, applied ?? current.number, draft?.version ?? null);
};

export interface RevisionTarget {
  server: typeof servers.$inferSelect;
  machine: typeof machines.$inferSelect;
  key: Buffer;
  /** A revisão mais nova do servidor. */
  current: RevisionRow;
}

/** Acha o servidor e garante a revisão 1; erros viram 404, 409, 502 ou 503. */
export async function withRevisions<T>(
  { db, config, repos }: { db: Db; config: Config; repos: RevisionRepos },
  reply: FastifyReply,
  serverId: string,
  run: (target: RevisionTarget) => Promise<T>,
): Promise<T | FastifyReply> {
  const [found] = await db
    .select({ server: servers, machine: machines })
    .from(servers)
    .innerJoin(machines, eq(servers.machineId, machines.id))
    .where(eq(servers.id, serverId))
    .limit(1);
  if (!found) return apiError(reply, 404, "nao_encontrado", "Servidor não encontrado.");
  const key = config.secretKey;
  if (!key) return machineDown(reply);
  let current: RevisionRow;
  try {
    current = await ensureRevisions(db, config, repos, found.server, found.machine);
  } catch (error) {
    if (error instanceof Installing) {
      return apiError(reply, 409, "servidor_instalando", "Espere a instalação terminar.");
    }
    if (error instanceof WingsUnavailable || error instanceof WingsRejected) {
      reply.log.warn({ err: error }, "não deu para ler o server.properties para a revisão 1");
      return machineDown(reply);
    }
    if (error instanceof HistoryUnavailable) return historyDown(reply, error);
    throw error;
  }
  return run({ ...found, key, current });
}

export const revisionRoutes: FastifyPluginAsyncTypebox<{ db: Db; config: Config }> = async (
  app,
  { db, config },
) => {
  app.decorateRequest("user", null);
  app.addHook("preHandler", requireUser(db));
  const deps = { db, config, repos: new RevisionRepos(config.revisionsDir) };
  const secretsOf = (key: Buffer, row: RevisionRow) =>
    openSecrets(key, row.secretsEncrypted, revisionContext(row.serverId, row.number));
  const findRevision = async (serverId: string, number: number) =>
    (
      await db
        .select()
        .from(serverRevisions)
        .where(and(eq(serverRevisions.serverId, serverId), eq(serverRevisions.number, number)))
    )[0];

  app.get(
    "/servers/:serverId/revisions",
    {
      schema: {
        params: Params,
        response: {
          200: Type.Object({
            currentRevision: Type.Integer(),
            appliedRevision: Nullable(Type.Integer()),
            revisions: Type.Array(RevisionSummary),
          }),
          ...Errors,
        },
      },
    },
    async (request, reply) =>
      withRevisions(deps, reply, request.params.serverId, async ({ server }) => {
        const rows = await db
          .select()
          .from(serverRevisions)
          .where(eq(serverRevisions.serverId, server.id))
          .orderBy(desc(serverRevisions.number));
        const [applied] = await db
          .select({ number: servers.appliedRevision })
          .from(servers)
          .where(eq(servers.id, server.id));
        return {
          currentRevision: rows[0]?.number ?? 0,
          appliedRevision: applied?.number ?? null,
          revisions: rows.map(summary),
        };
      }),
  );

  app.get(
    "/servers/:serverId/revisions/:number",
    {
      schema: {
        params: RevisionParams,
        response: {
          200: Type.Intersect([RevisionSummary, Type.Object({ config: ServerConfig })]),
          ...Errors,
        },
      },
    },
    async (request, reply) =>
      withRevisions(deps, reply, request.params.serverId, async ({ server, key }) => {
        const row = await findRevision(server.id, request.params.number);
        if (!row) return apiError(reply, 404, "nao_encontrado", "Revisão não encontrada.");
        return { ...summary(row), config: publicConfig(row.config, secretsOf(key, row)) };
      }),
  );

  // O que muda se o servidor voltar para esta revisão: da atual para ela, mais o pendente.
  app.get(
    "/servers/:serverId/revisions/:number/diff",
    { schema: { params: RevisionParams, response: { 200: Preview, ...Errors } } },
    async (request, reply) =>
      withRevisions(deps, reply, request.params.serverId, async (found) => {
        const { server, key, current } = found;
        const target = await findRevision(server.id, request.params.number);
        if (!target) return apiError(reply, 404, "nao_encontrado", "Revisão não encontrada.");
        const version = await restoreVersion(db, target.number, current, server.appliedRevision);
        return previewOf(db, found, target.config, secretsOf(key, target), version);
      }),
  );
};
