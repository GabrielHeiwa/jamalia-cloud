import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { type TSchema, Type } from "@sinclair/typebox";
import { and, desc, eq } from "drizzle-orm";
import type { FastifyReply } from "fastify";
import {
  BackupBusy,
  BackupMissing,
  type BackupTarget,
  isRestoring,
  publicBackup,
  RETENTION,
  RestoreBusy,
  removeBackup,
  SaveNotPaused,
  startBackup,
  startRestore,
} from "../backups/backups.js";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import {
  backupFailures,
  backupKinds,
  backupStatuses,
  machines,
  restoreStatuses,
  serverBackups,
  servers,
} from "../db/schema.js";
import { serial } from "../revisions/store.js";
import { WingsRejected, WingsUnavailable } from "../servers/wings.js";
import { requireUser } from "./auth.js";
import { apiError, ErrorBody, restoringNow } from "./errors.js";
import { machineDown } from "./servers.js";

const Params = Type.Object({ serverId: Type.String({ format: "uuid" }) });
const BackupParams = Type.Object({
  serverId: Type.String({ format: "uuid" }),
  backupId: Type.String({ format: "uuid" }),
});
const Note = Type.String({ maxLength: 200, pattern: "^[^\\x00-\\x1f\\x7f]*$" });
const Errors = {
  400: ErrorBody,
  401: ErrorBody,
  404: ErrorBody,
  409: ErrorBody,
  422: ErrorBody,
  502: ErrorBody,
  503: ErrorBody,
};
const Nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()]);
const oneOf = <T extends readonly string[]>(values: T) =>
  Type.Unsafe<T[number]>({ type: "string", enum: [...values] });
/** `Backup` do contrato (docs/api/openapi.yaml). */
export const Backup = Type.Object({
  id: Type.String(),
  kind: oneOf(backupKinds),
  weekly: Type.Boolean(),
  status: oneOf(backupStatuses),
  failure: Nullable(oneOf(backupFailures)),
  revision: Nullable(Type.Integer()),
  minecraftVersion: Type.String(),
  paperBuild: Type.Integer(),
  sizeBytes: Nullable(Type.Integer()),
  checksum: Nullable(Type.String()),
  savePaused: Type.Boolean(),
  note: Nullable(Type.String()),
  createdAt: Type.String(),
  finishedAt: Nullable(Type.String()),
  lastRestore: Nullable(
    Type.Object({
      status: oneOf(restoreStatuses),
      startedAt: Type.String(),
      finishedAt: Nullable(Type.String()),
    }),
  ),
});

/** A pasta de backups da máquina (E2-09): o `backup_directory` do config.yml do Wings. */
export const backupDirOf = (machine: typeof machines.$inferSelect) =>
  `${machine.dataDir.replace(/\/+$/, "")}/backups`;

export const backupRoutes: FastifyPluginAsyncTypebox<{ db: Db; config: Config }> = async (
  app,
  { db, config },
) => {
  app.decorateRequest("user", null);
  app.addHook("preHandler", requireUser(db));

  async function findServer(id: string) {
    const [found] = await db
      .select({ server: servers, machine: machines })
      .from(servers)
      .innerJoin(machines, eq(servers.machineId, machines.id))
      .where(eq(servers.id, id))
      .limit(1);
    return found;
  }

  const List = Type.Object({
    backups: Type.Array(Backup),
    restoring: Nullable(Type.String()),
    directory: Type.String(),
    dailyHour: Type.Integer(),
    retention: Type.Object({
      daily: Type.Integer(),
      weekly: Type.Integer(),
      publish: Type.Integer(),
      before_revert: Type.Integer(),
    }),
  });
  app.get(
    "/servers/:serverId/backups",
    { schema: { params: Params, response: { 200: List, ...Errors } } },
    async (request, reply) => {
      const found = await findServer(request.params.serverId);
      if (!found) return apiError(reply, 404, "nao_encontrado", "Servidor não encontrado.");
      const rows = await db
        .select()
        .from(serverBackups)
        .where(eq(serverBackups.serverId, found.server.id))
        .orderBy(desc(serverBackups.createdAt));
      return {
        backups: rows.map(publicBackup),
        restoring: rows.find((row) => row.restoreStatus === "restoring")?.id ?? null,
        directory: backupDirOf(found.machine),
        dailyHour: config.backupDailyHour,
        retention: RETENTION,
      };
    },
  );

  app.get(
    "/servers/:serverId/backups/:backupId",
    { schema: { params: BackupParams, response: { 200: Backup, ...Errors } } },
    async (request, reply) => {
      const [row] = await db
        .select()
        .from(serverBackups)
        .where(
          and(
            eq(serverBackups.id, request.params.backupId),
            eq(serverBackups.serverId, request.params.serverId),
          ),
        );
      if (!row) return apiError(reply, 404, "nao_encontrado", "Backup não encontrado.");
      return publicBackup(row);
    },
  );

  // E2-08: backup manual, que só sai quando o dono apaga.
  app.post(
    "/servers/:serverId/backups",
    {
      schema: {
        params: Params,
        body: Type.Object({ note: Type.Optional(Note) }, { additionalProperties: false }),
        response: { 202: Backup, ...Errors },
      },
      // O corpo é opcional no contrato: pedido sem corpo vale como `{}`.
      preValidation: async (request) => {
        request.body ??= {};
      },
    },
    async (request, reply) => {
      const found = await findServer(request.params.serverId);
      if (!found) return apiError(reply, 404, "nao_encontrado", "Servidor não encontrado.");
      if (found.server.state === "installing") {
        return apiError(reply, 409, "servidor_instalando", "Espere a instalação terminar.");
      }
      const key = config.secretKey;
      if (!key) return machineDown(reply);
      const target: BackupTarget = { ...found, key };
      try {
        const note = request.body?.note?.trim() || null;
        const row = await startBackup(db, target, { kind: "manual", note }, request.log);
        return reply.code(202).send(publicBackup(row));
      } catch (error) {
        if (error instanceof BackupBusy) {
          return apiError(
            reply,
            409,
            "backup_em_andamento",
            "Já tem um backup sendo feito. Espere terminar.",
          );
        }
        if (error instanceof RestoreBusy) return restoringNow(reply);
        if (error instanceof SaveNotPaused) {
          return apiError(
            reply,
            502,
            "gravacao_nao_pausada",
            "O jogo não confirmou que salvou o mundo. Nada foi copiado; tente de novo.",
          );
        }
        if (error instanceof WingsUnavailable || error instanceof WingsRejected) {
          request.log.warn({ err: error }, "pedido de backup ao Wings falhou");
          return machineDown(reply);
        }
        throw error;
      }
    },
  );

  async function findBackup(serverId: string, backupId: string) {
    const [row] = await db
      .select()
      .from(serverBackups)
      .where(and(eq(serverBackups.id, backupId), eq(serverBackups.serverId, serverId)));
    return row;
  }
  const wrongName = (reply: FastifyReply, action: string) =>
    apiError(reply, 422, "confirmacao_invalida", `Digite o nome exato do servidor para ${action}.`);

  // E2-08 e G-06: apagar um backup, de qualquer tipo, com o nome do servidor como confirmação.
  app.delete(
    "/servers/:serverId/backups/:backupId",
    {
      schema: {
        params: BackupParams,
        querystring: Type.Object({ confirm: Type.String({ maxLength: 64 }) }),
        response: { 204: Type.Null(), ...Errors },
      },
    },
    async (request, reply) => {
      const found = await findServer(request.params.serverId);
      const backup = found && (await findBackup(found.server.id, request.params.backupId));
      if (!found || !backup) return apiError(reply, 404, "nao_encontrado", "Backup não encontrado.");
      if (request.query.confirm !== found.server.name) return wrongName(reply, "apagar o backup");
      if (backup.status === "creating") {
        return apiError(reply, 409, "backup_em_andamento", "Este backup ainda está sendo feito.");
      }
      if (backup.restoreStatus === "restoring") return restoringNow(reply);
      const key = config.secretKey;
      if (!key) return machineDown(reply);
      try {
        await removeBackup(db, { ...found, key }, backup);
      } catch (error) {
        if (!(error instanceof WingsUnavailable || error instanceof WingsRejected)) throw error;
        request.log.warn({ err: error }, "Wings não apagou o backup");
        return machineDown(reply);
      }
      return reply.code(204).send(null);
    },
  );

  const Conflict = Type.Object({
    ...ErrorBody.properties,
    revision: Type.Optional(Nullable(Type.Integer())),
  });
  // E2-05 e G-06: restaurar troca o mundo pelo do backup, com o nome do servidor como confirmação.
  app.post(
    "/servers/:serverId/backups/:backupId/restore",
    {
      schema: {
        params: BackupParams,
        body: Type.Object({ confirm: Type.String({ maxLength: 64 }) }, { additionalProperties: false }),
        response: { 202: Backup, ...Errors, 409: Conflict },
      },
    },
    async (request, reply) => {
      const key = config.secretKey;
      const found = await findServer(request.params.serverId);
      const backup = found && (await findBackup(found.server.id, request.params.backupId));
      if (!found || !backup) return apiError(reply, 404, "nao_encontrado", "Backup não encontrado.");
      const { server } = found;
      if (request.body.confirm !== server.name) return wrongName(reply, "restaurar o backup");
      if (!key) return machineDown(reply);
      // Na fila do servidor: não cruza com uma publicação, uma volta ou outra restauração.
      return serial(server.id, async () => {
        const [now] = await db.select().from(servers).where(eq(servers.id, server.id));
        if (!now) return apiError(reply, 404, "nao_encontrado", "Backup não encontrado.");
        if (now.state === "installing") {
          return apiError(reply, 409, "servidor_instalando", "Espere a instalação terminar.");
        }
        if (backup.status !== "ready") {
          return apiError(reply, 409, "backup_indisponivel", "Este backup não está pronto para restaurar.");
        }
        // O mundo só restaura no mesmo programa (versão e build do Paper) da revisão aplicada.
        if (backup.minecraftVersion !== now.minecraftVersion || backup.paperBuild !== now.paperBuild) {
          const back = backup.revision === null ? "" : ` Volte para a revisão ${backup.revision} antes.`;
          return reply.code(409).send({
            error: "versao_diferente",
            message: `Este backup é de outra versão do servidor.${back}`,
            revision: backup.revision,
          });
        }
        const [copying] = await db
          .select({ id: serverBackups.id })
          .from(serverBackups)
          .where(and(eq(serverBackups.serverId, server.id), eq(serverBackups.status, "creating")))
          .limit(1);
        if (copying) {
          return apiError(reply, 409, "backup_em_andamento", "Espere o backup em andamento terminar.");
        }
        if (await isRestoring(db, server.id)) return restoringNow(reply);
        try {
          const row = await startRestore(db, { server: now, machine: found.machine, key }, backup);
          return reply.code(202).send(publicBackup(row));
        } catch (error) {
          if (error instanceof RestoreBusy) return restoringNow(reply);
          if (error instanceof BackupMissing) {
            return apiError(reply, 409, "backup_sumiu", "O arquivo deste backup não está mais na máquina.");
          }
          if (error instanceof WingsUnavailable || error instanceof WingsRejected) {
            request.log.warn({ err: error }, "pedido de restauração ao Wings falhou");
            return machineDown(reply);
          }
          throw error;
        }
      });
    },
  );
};
