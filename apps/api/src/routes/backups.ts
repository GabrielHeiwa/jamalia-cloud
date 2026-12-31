import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { type TSchema, Type } from "@sinclair/typebox";
import { and, desc, eq } from "drizzle-orm";
import {
  BackupBusy,
  type BackupTarget,
  publicBackup,
  RETENTION,
  SaveNotPaused,
  startBackup,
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
import { WingsRejected, WingsUnavailable } from "../servers/wings.js";
import { requireUser } from "./auth.js";
import { apiError, ErrorBody } from "./errors.js";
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
};
