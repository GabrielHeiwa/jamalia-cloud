import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import { and, eq, ne, sum } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { type RevisionConfig, serverDrafts, serverRevisions, servers } from "../db/schema.js";
import { ApplyFailed, applyRevision } from "../revisions/apply.js";
import { compare } from "../revisions/compare.js";
import { HistoryUnavailable, RevisionRepos } from "../revisions/git.js";
import {
  addRevision,
  draftContext,
  latestRevision,
  openSecrets,
  type RevisionRow,
  revisionContext,
  type Secrets,
  serial,
} from "../revisions/store.js";
import { requireUser } from "./auth.js";
import { draftVersion } from "./drafts.js";
import { apiError, ErrorBody } from "./errors.js";
import {
  effectOf,
  historyDown,
  RevisionSummary,
  type RevisionTarget,
  restoreVersion,
  summary,
  withRevisions,
} from "./revisions.js";

const Params = Type.Object({ serverId: Type.String({ format: "uuid" }) });
const RevisionParams = Type.Object({ ...Params.properties, number: Type.Integer({ minimum: 1 }) });
const Published = Type.Object({
  revision: RevisionSummary,
  applied: Type.Union(["next_start", "live", "restarted", "reinstalling"].map((v) => Type.Literal(v))),
});
const Base = {
  baseRevision: Type.Integer({ minimum: 1 }),
  version: Type.String({ maxLength: 100 }),
  confirmDowngrade: Type.Boolean({ default: false }),
};
// Sem caracteres de controle: o NUL nem cabe no banco, e a nota vira a mensagem do commit.
const Note = Type.String({ maxLength: 200, pattern: "^[^\\x00-\\x1f\\x7f]*$" });
const Errors = { 401: ErrorBody, 404: ErrorBody, 409: ErrorBody, 502: ErrorBody, 503: ErrorBody };
const OLDER_VERSION =
  "Voltar para uma versão mais antiga do Minecraft pode estragar o mundo. Confirme para seguir.";

interface Release {
  config: RevisionConfig;
  secrets: Secrets;
  baseRevision: number;
  /** A `version` da prévia que a pessoa viu e como calcular a de agora. */
  version: string;
  versionNow: (current: RevisionRow, applied: number | null) => string | Promise<string>;
  confirmDowngrade: boolean;
  note: string | null;
  restoredFrom: number | null;
  message: string;
  /** Roda depois de criar a revisão e antes de aplicar. */
  after?: () => Promise<unknown>;
}

export const publishRoutes: FastifyPluginAsyncTypebox<{ db: Db; config: Config }> = async (
  app,
  { db, config },
) => {
  app.decorateRequest("user", null);
  app.addHook("preHandler", requireUser(db));
  const repos = new RevisionRepos(config.revisionsDir);
  const deps = { db, config, repos };
  const secretsOf = (key: Buffer, row: RevisionRow) =>
    openSecrets(key, row.secretsEncrypted, revisionContext(row.serverId, row.number));
  const findRevision = async (serverId: string, number: number) =>
    (
      await db
        .select()
        .from(serverRevisions)
        .where(and(eq(serverRevisions.serverId, serverId), eq(serverRevisions.number, number)))
    )[0];
  const fresh = async (serverId: string) =>
    (await db.select().from(servers).where(eq(servers.id, serverId)))[0];
  const installing = (reply: FastifyReply) =>
    apiError(reply, 409, "servidor_instalando", "Espere a instalação terminar.");

  /** Aplica `to` a partir da revisão que está no servidor; 502 se a máquina não aceitar. */
  async function apply(reply: FastifyReply, target: RevisionTarget, to: RevisionRow, status: number) {
    const server = (await fresh(target.server.id)) ?? target.server;
    const from = (server.appliedRevision && (await findRevision(server.id, server.appliedRevision))) || to;
    try {
      const applied = await applyRevision(db, { ...target, server }, from, to);
      return reply.code(status).send({ revision: summary(to), applied });
    } catch (error) {
      if (!(error instanceof ApplyFailed)) throw error;
      reply.log.warn({ err: error, server: server.id }, "revisão criada, mas não aplicada");
      return apiError(reply, 502, "revisao_nao_aplicada", "Criada, mas não aplicada. Tente aplicar de novo.");
    }
  }

  /** Cria a revisão seguinte com `input` e aplica. Rode dentro de `serial`. */
  async function release(
    request: FastifyRequest,
    reply: FastifyReply,
    target: RevisionTarget,
    input: Release,
  ) {
    const { machine, key } = target;
    const server = (await fresh(target.server.id)) ?? target.server;
    const current = (await latestRevision(db, server.id)) as RevisionRow;
    if (server.state === "installing") return installing(reply);
    if (current.number !== input.baseRevision) {
      return apiError(reply, 409, "revisao_desatualizada", `A revisão ${current.number} entrou antes.`);
    }
    if ((await input.versionNow(current, server.appliedRevision)) !== input.version) {
      return apiError(reply, 409, "previa_desatualizada", "Algo mudou depois da prévia. Veja de novo.");
    }
    const { needs } = compare(current.config, secretsOf(key, current), input.config, input.secrets);
    // A versão mais antiga conta também da revisão aplicada, se a última não chegou ao servidor.
    const { downgrade } = await effectOf(db, key, { server, current }, input.config, input.secrets);
    if (needs === "nothing") {
      return apiError(reply, 409, "sem_mudancas", "Não há mudanças em relação à revisão atual.");
    }
    if (downgrade && !input.confirmDowngrade) {
      return apiError(reply, 409, "versao_mais_antiga", OLDER_VERSION);
    }
    if (machine.memoryTotalMb !== null && input.config.memoryMb > current.config.memoryMb) {
      const [others] = await db
        .select({ total: sum(servers.memoryMb).mapWith(Number) })
        .from(servers)
        .where(and(eq(servers.machineId, machine.id), ne(servers.id, server.id)));
      if ((others?.total ?? 0) + input.config.memoryMb > machine.memoryTotalMb) {
        return apiError(reply, 409, "memoria_insuficiente", "A máquina não tem memória livre para isso.");
      }
    }
    const row = await addRevision(db, repos, key, server.id, {
      config: input.config,
      secrets: input.secrets,
      authorId: request.user?.id ?? null,
      authorName: request.user?.username ?? null,
      note: input.note,
      restoredFrom: input.restoredFrom,
      message: input.message,
    }).catch((error: unknown) => (error instanceof HistoryUnavailable ? error : Promise.reject(error)));
    if (row instanceof HistoryUnavailable) return historyDown(reply, row);
    await input.after?.();
    return apply(reply, target, row, 201);
  }

  app.post(
    "/servers/:serverId/draft/publish",
    {
      schema: {
        params: Params,
        body: Type.Object({ ...Base, note: Type.Optional(Note) }),
        response: { 201: Published, 400: ErrorBody, ...Errors },
      },
    },
    async (request, reply) =>
      withRevisions(deps, reply, request.params.serverId, (target) =>
        serial(target.server.id, async () => {
          const { serverId } = request.params;
          const [draft] = await db.select().from(serverDrafts).where(eq(serverDrafts.serverId, serverId));
          if (!draft) return apiError(reply, 409, "sem_rascunho", "Salve um rascunho antes de publicar.");
          const note = request.body.note?.trim() || null;
          return release(request, reply, target, {
            ...request.body,
            versionNow: (current, applied) => draftVersion(current, applied, draft),
            config: draft.config,
            secrets: openSecrets(target.key, draft.secretsEncrypted, draftContext(serverId)),
            note,
            restoredFrom: null,
            message: note ?? "publica o rascunho",
            after: () => db.delete(serverDrafts).where(eq(serverDrafts.serverId, serverId)),
          });
        }),
      ),
  );

  // A revisão atual não chegou ao servidor (máquina fora do ar ao publicar): tenta de novo.
  app.post(
    "/servers/:serverId/revisions/apply",
    { schema: { params: Params, response: { 200: Published, ...Errors } } },
    async (request, reply) =>
      withRevisions(deps, reply, request.params.serverId, (target) =>
        serial(target.server.id, async () => {
          const server = await fresh(target.server.id);
          if (server?.state === "installing") return installing(reply);
          const current = (await latestRevision(db, target.server.id)) as RevisionRow;
          if (server?.appliedRevision === current.number) {
            return apiError(reply, 409, "ja_aplicada", "A revisão atual já está no servidor.");
          }
          return apply(reply, target, current, 200);
        }),
      ),
  );

  // E2-04 e E2-05: voltar cria uma revisão nova igual à escolhida e nunca mexe no mundo.
  // Aqui entram, com a parte de backups, o backup do mundo antes de voltar e a pergunta se o
  // dono quer restaurar um backup. Até lá, voltar só troca a configuração.
  app.post(
    "/servers/:serverId/revisions/:number/restore",
    {
      schema: {
        params: RevisionParams,
        body: Type.Object(Base),
        response: { 201: Published, 400: ErrorBody, ...Errors },
      },
    },
    async (request, reply) =>
      withRevisions(deps, reply, request.params.serverId, (target) =>
        serial(target.server.id, async () => {
          const { number } = request.params;
          const old = await findRevision(target.server.id, number);
          if (!old) return apiError(reply, 404, "nao_encontrado", "Revisão não encontrada.");
          return release(request, reply, target, {
            ...request.body,
            versionNow: (current, applied) => restoreVersion(db, number, current, applied),
            config: old.config,
            secrets: secretsOf(target.key, old),
            note: null,
            restoredFrom: number,
            message: `volta para a revisão ${number}`,
          });
        }),
      ),
  );
};
