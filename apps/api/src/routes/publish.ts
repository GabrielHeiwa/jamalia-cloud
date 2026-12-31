import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import { and, desc, eq } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  BackupBusy,
  BackupFailed,
  type BackupRow,
  backupAndWait,
  isRestoring,
  publicBackup,
  RestoreBusy,
  SaveNotPaused,
} from "../backups/backups.js";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { type RevisionConfig, serverBackups, serverDrafts, serverRevisions, servers } from "../db/schema.js";
import { ApplyFailed, applyRevision } from "../revisions/apply.js";
import { compare, fingerprint, heavier, type Needs } from "../revisions/compare.js";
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
import { withMachineLocked } from "../servers/memory.js";
import { WingsRejected, WingsUnavailable } from "../servers/wings.js";
import { requireUser } from "./auth.js";
import { Backup } from "./backups.js";
import { draftVersion } from "./drafts.js";
import { apiError, ErrorBody, restoringNow } from "./errors.js";
import {
  historyDown,
  Preview,
  previewOf,
  RevisionSummary,
  type RevisionTarget,
  restoreVersion,
  summary,
  Unread,
  withDisk,
  withRevisions,
} from "./revisions.js";
import { machineDown } from "./servers.js";

const Params = Type.Object({ serverId: Type.String({ format: "uuid" }) });
const RevisionParams = Type.Object({ ...Params.properties, number: Type.Integer({ minimum: 1 }) });
const Published = Type.Object({
  revision: RevisionSummary,
  applied: Type.Union(["next_start", "live", "restarted", "reinstalling"].map((v) => Type.Literal(v))),
  /** O backup do mundo feito antes de criar a revisão; não vem em aplicar de novo. */
  backup: Type.Optional(Backup),
});
/** Voltar traz também os backups prontos da revisão de destino, para a pergunta do E2-05. */
const Reverted = Type.Object({ ...Published.properties, backups: Type.Array(Backup) });
const Base = {
  baseRevision: Type.Integer({ minimum: 1 }),
  version: Type.String({ maxLength: 100 }),
  confirmDowngrade: Type.Boolean({ default: false }),
};
const Retry = Type.Object({
  /** A revisão pendente que a tela mostra. */
  revision: Type.Optional(Type.Integer({ minimum: 1 })),
  /** A `version` da prévia de um 409 `previa_desatualizada` que o dono confirmou. */
  version: Type.Optional(Type.String({ maxLength: 100 })),
});
// Sem caracteres de controle: o NUL nem cabe no banco, e a nota vira a mensagem do commit.
const Note = Type.String({ maxLength: 200, pattern: "^[^\\x00-\\x1f\\x7f]*$" });
const Errors = { 401: ErrorBody, 404: ErrorBody, 409: ErrorBody, 502: ErrorBody, 503: ErrorBody };
// Em `previa_desatualizada` o 409 traz a prévia de agora, para a tela pedir a confirmação de novo.
const Stale = Type.Object({ ...ErrorBody.properties, preview: Type.Optional(Preview) });
type Server = typeof servers.$inferSelect;
const OLDER_VERSION =
  "Voltar para uma versão mais antiga do Minecraft pode estragar o mundo. Confirme para seguir.";

interface Release {
  config: RevisionConfig;
  secrets: Secrets;
  baseRevision: number;
  /** A `version` da prévia que a pessoa viu. */
  version: string;
  /** A prévia de agora, com o server.properties da máquina: a `version` dela precisa bater. */
  preview: (target: RevisionTarget) => ReturnType<typeof previewOf>;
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
  const noMemory = (reply: FastifyReply) =>
    apiError(reply, 409, "memoria_insuficiente", "A máquina não tem memória livre para isso.");

  /**
   * Confere e reserva `memoryMb` para o servidor com a máquina travada no banco: duas
   * publicações ou repetições ao mesmo tempo não contam a mesma memória livre.
   */
  async function reserve(server: Server, memoryMb: number) {
    // Ao reduzir, a memória de antes segue reservada pela revisão aplicada até a nova chegar.
    if (memoryMb <= server.memoryMb) return true;
    const done = await withMachineLocked(db, server.machineId, memoryMb, server.id, (tx) =>
      tx.update(servers).set({ memoryMb }).where(eq(servers.id, server.id)),
    );
    return done !== "sem_memoria";
  }
  const unread = (error: unknown) => (error instanceof Unread ? error : Promise.reject(error));
  const notRead = (reply: FastifyReply, error: Unread) => {
    reply.log.warn({ err: error }, "não deu para ler o server.properties ao confirmar");
    return machineDown(reply);
  };
  const stale = (reply: FastifyReply, message: string, preview: unknown) =>
    reply.code(409).send({ error: "previa_desatualizada", message, preview });

  /**
   * Aplica `to` a partir da revisão que está no servidor, sem passar do efeito `allowed` que o
   * dono confirmou; 502 se a máquina não aceitar.
   */
  async function apply(
    reply: FastifyReply,
    target: RevisionTarget,
    to: RevisionRow,
    status: number,
    allowed: Needs,
    extra: object = {},
  ) {
    const server = (await fresh(target.server.id)) ?? target.server;
    const from = (server.appliedRevision && (await findRevision(server.id, server.appliedRevision))) || to;
    try {
      const applied = await applyRevision(db, { ...target, server }, from, to, { allowed });
      return reply.code(status).send({ revision: summary(to), applied, ...extra });
    } catch (error) {
      if (!(error instanceof ApplyFailed)) throw error;
      reply.log.warn({ err: error, server: server.id }, "revisão criada, mas não aplicada");
      return apiError(reply, 502, "revisao_nao_aplicada", "Criada, mas não aplicada. Tente aplicar de novo.");
    }
  }

  /** Backups prontos com a etiqueta da revisão `number`, do mais novo para o mais antigo. */
  const readyAt = async (serverId: string, number: number) =>
    (
      await db
        .select()
        .from(serverBackups)
        .where(
          and(
            eq(serverBackups.serverId, serverId),
            eq(serverBackups.status, "ready"),
            eq(serverBackups.revision, number),
          ),
        )
        .orderBy(desc(serverBackups.createdAt))
    ).map(publicBackup);
  function backupError(reply: FastifyReply, error: unknown) {
    if (error instanceof BackupBusy) {
      return apiError(reply, 409, "backup_em_andamento", "Espere o backup em andamento terminar.");
    }
    if (error instanceof RestoreBusy) return restoringNow(reply);
    if (error instanceof BackupFailed || error instanceof SaveNotPaused) {
      return apiError(reply, 502, "backup_falhou", "O backup do mundo não terminou. Nada foi criado.");
    }
    if (error instanceof WingsUnavailable || error instanceof WingsRejected) return machineDown(reply);
    throw error;
  }

  /** Cria a revisão seguinte com `input` e aplica. Rode dentro de `serial`. */
  async function release(
    request: FastifyRequest,
    reply: FastifyReply,
    target: RevisionTarget,
    input: Release,
  ) {
    const { key } = target;
    const server = (await fresh(target.server.id)) ?? target.server;
    const current = (await latestRevision(db, server.id)) as RevisionRow;
    if (server.state === "installing") return installing(reply);
    if (await isRestoring(db, server.id)) return restoringNow(reply);
    if (current.number !== input.baseRevision) {
      return apiError(reply, 409, "revisao_desatualizada", `A revisão ${current.number} entrou antes.`);
    }
    // A prévia é refeita aqui, lendo o disco: se o efeito mudou, nada é criado e a tela confirma de novo.
    // Sem a leitura, também nada é criado: o efeito confirmado pode não ser o que aplicar faria.
    const preview = await input.preview({ ...target, server, current }).catch(unread);
    if (preview instanceof Unread) return notRead(reply, preview);
    if (preview.version !== input.version) {
      return stale(reply, "Algo mudou depois da prévia. Veja de novo.", preview);
    }
    const { needs } = compare(current.config, secretsOf(key, current), input.config, input.secrets);
    if (needs === "nothing") {
      return apiError(reply, 409, "sem_mudancas", "Não há mudanças em relação à revisão atual.");
    }
    // A versão mais antiga conta também da revisão aplicada, se a última não chegou ao servidor.
    if (preview.downgrade && !input.confirmDowngrade) {
      return apiError(reply, 409, "versao_mais_antiga", OLDER_VERSION);
    }
    if (!(await reserve(server, input.config.memoryMb))) return noMemory(reply);
    // Sem a revisão, a reserva volta para o que o servidor tinha.
    const giveBack = () =>
      db.update(servers).set({ memoryMb: server.memoryMb }).where(eq(servers.id, server.id));
    // E2-04 e E2-07: o mundo de agora fica guardado antes de a revisão nova existir. Sem o
    // backup pronto, nada é criado nem aplicado.
    const kind = input.restoredFrom === null ? "publish" : "before_revert";
    const waitMs = config.backupWaitSeconds * 1000;
    let backup: BackupRow;
    try {
      backup = await backupAndWait(db, { ...target, server }, kind, waitMs, request.log);
    } catch (error) {
      await giveBack();
      return backupError(reply, error);
    }
    const row = await addRevision(db, repos, key, server.id, {
      config: input.config,
      secrets: input.secrets,
      authorId: request.user?.id ?? null,
      authorName: request.user?.username ?? null,
      note: input.note,
      restoredFrom: input.restoredFrom,
      message: input.message,
      confirmedNeeds: preview.needs,
    }).catch(async (error: unknown) => {
      await giveBack();
      return error instanceof HistoryUnavailable ? error : Promise.reject(error);
    });
    if (row instanceof HistoryUnavailable) return historyDown(reply, row);
    await input.after?.();
    const extra =
      input.restoredFrom === null
        ? { backup: publicBackup(backup) }
        : { backup: publicBackup(backup), backups: await readyAt(server.id, input.restoredFrom) };
    return apply(reply, target, row, 201, preview.needs, extra);
  }

  /** A prévia de aplicar de novo: da revisão que está no servidor para a pendente, com o disco. */
  async function retryPreview(target: RevisionTarget, from: RevisionRow) {
    const { key, current } = target;
    const secrets = secretsOf(key, current);
    const direct = compare(from.config, secretsOf(key, from), current.config, secrets);
    const options = { strict: true, always: true };
    const effect = await withDisk(db, target, direct, current.config, secrets, options);
    const version = fingerprint("repetir", current.number, from.number, effect.needs);
    return { ...effect, baseRevision: current.number, version };
  }

  app.post(
    "/servers/:serverId/draft/publish",
    {
      schema: {
        params: Params,
        body: Type.Object({ ...Base, note: Type.Optional(Note) }),
        response: { 201: Published, 400: ErrorBody, ...Errors, 409: Stale },
      },
    },
    async (request, reply) =>
      withRevisions(deps, reply, request.params.serverId, (target) =>
        serial(target.server.id, async () => {
          const { serverId } = request.params;
          const [draft] = await db.select().from(serverDrafts).where(eq(serverDrafts.serverId, serverId));
          if (!draft) return apiError(reply, 409, "sem_rascunho", "Salve um rascunho antes de publicar.");
          const note = request.body.note?.trim() || null;
          const secrets = openSecrets(target.key, draft.secretsEncrypted, draftContext(serverId));
          return release(request, reply, target, {
            ...request.body,
            preview: (now) =>
              previewOf(
                db,
                now,
                draft.config,
                secrets,
                draftVersion(now.current, now.server.appliedRevision, draft),
                true,
              ),
            config: draft.config,
            secrets,
            note,
            restoredFrom: null,
            message: note ?? "publica o rascunho",
            after: () => db.delete(serverDrafts).where(eq(serverDrafts.serverId, serverId)),
          });
        }),
      ),
  );

  // A revisão atual não chegou ao servidor (máquina fora do ar ao publicar): tenta de novo, só a
  // revisão que a tela mostra (`revision`) e só com o efeito que o dono confirmou.
  app.post(
    "/servers/:serverId/revisions/apply",
    {
      schema: {
        params: Params,
        body: Retry,
        response: { 200: Published, ...Errors, 409: Stale },
      },
      // O corpo é opcional: sem ele, vale o efeito confirmado ao publicar ou voltar.
      preValidation: async (request) => {
        request.body ??= {};
      },
    },
    async (request, reply) =>
      withRevisions(deps, reply, request.params.serverId, (target) =>
        serial(target.server.id, async () => {
          const server = (await fresh(target.server.id)) ?? target.server;
          if (server.state === "installing") return installing(reply);
          if (await isRestoring(db, server.id)) return restoringNow(reply);
          const current = (await latestRevision(db, target.server.id)) as RevisionRow;
          if (server.appliedRevision === current.number) {
            return apiError(reply, 409, "ja_aplicada", "A revisão atual já está no servidor.");
          }
          const { revision, version } = request.body;
          const from =
            (server.appliedRevision && (await findRevision(server.id, server.appliedRevision))) || current;
          const preview = await retryPreview({ ...target, server, current }, from).catch(unread);
          if (preview instanceof Unread) return notRead(reply, preview);
          if (revision !== undefined && revision !== current.number) {
            return stale(reply, `A revisão pendente agora é a ${current.number}. Veja de novo.`, preview);
          }
          // Sem `version`, vale o efeito confirmado ao publicar ou voltar; com ela, o da prévia de um 409.
          const changed =
            version === undefined
              ? heavier(preview.needs, current.confirmedNeeds ?? "nothing")
              : version !== preview.version;
          if (changed) return stale(reply, "O efeito mudou desde a confirmação. Veja de novo.", preview);
          // A memória livre pode ter acabado desde a publicação: confere e reserva de novo.
          if (!(await reserve(server, current.config.memoryMb))) return noMemory(reply);
          if (version !== undefined) {
            await db
              .update(serverRevisions)
              .set({ confirmedNeeds: preview.needs })
              .where(
                and(eq(serverRevisions.serverId, server.id), eq(serverRevisions.number, current.number)),
              );
          }
          return apply(reply, target, current, 200, preview.needs);
        }),
      ),
  );

  // E2-04 e E2-05: voltar faz um backup do mundo, cria uma revisão nova igual à escolhida e nunca
  // mexe no mundo. A resposta traz os backups da revisão de destino, para a tela perguntar se o
  // dono quer restaurar um deles.
  app.post(
    "/servers/:serverId/revisions/:number/restore",
    {
      schema: {
        params: RevisionParams,
        body: Type.Object(Base),
        response: { 201: Reverted, 400: ErrorBody, ...Errors, 409: Stale },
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
            preview: async (now) =>
              previewOf(
                db,
                now,
                old.config,
                secretsOf(now.key, old),
                await restoreVersion(db, number, now.current, now.server.appliedRevision),
                true,
              ),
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
