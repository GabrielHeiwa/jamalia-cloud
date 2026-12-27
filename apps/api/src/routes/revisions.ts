import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { type TSchema, Type } from "@sinclair/typebox";
import { and, desc, eq } from "drizzle-orm";
import type { FastifyReply } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { machines, type RevisionConfig, serverRevisions, servers } from "../db/schema.js";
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

const Nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()]);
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
const RevisionSummary = Type.Object({
  number: Type.Integer(),
  createdAt: Type.String(),
  author: Nullable(Type.String()),
  note: Nullable(Type.String()),
  restoredFrom: Nullable(Type.Integer()),
  commit: Type.String(),
});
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

export const revisionRoutes: FastifyPluginAsyncTypebox<{ db: Db; config: Config }> = async (
  app,
  { db, config },
) => {
  app.decorateRequest("user", null);
  app.addHook("preHandler", requireUser(db));
  const repos = new RevisionRepos(config.revisionsDir);

  /** Acha o servidor e garante a revisão 1; erros viram 404, 409, 502 ou 503. */
  async function withRevisions<T>(
    reply: FastifyReply,
    serverId: string,
    run: (server: typeof servers.$inferSelect, key: Buffer) => Promise<T>,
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
    try {
      await ensureRevisions(db, config, repos, found.server, found.machine);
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
    return run(found.server, key);
  }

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
      withRevisions(reply, request.params.serverId, async (server) => {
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
      withRevisions(reply, request.params.serverId, async (server, key) => {
        const [row] = await db
          .select()
          .from(serverRevisions)
          .where(
            and(eq(serverRevisions.serverId, server.id), eq(serverRevisions.number, request.params.number)),
          );
        if (!row) return apiError(reply, 404, "nao_encontrado", "Revisão não encontrada.");
        const secrets = openSecrets(key, row.secretsEncrypted, revisionContext(server.id, row.number));
        return { ...summary(row), config: publicConfig(row.config, secrets) };
      }),
  );
};
