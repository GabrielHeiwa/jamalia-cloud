import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import { and, asc, count, eq, isNotNull, isNull } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import { finishBackup, finishRestore } from "../backups/backups.js";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { machines, servers } from "../db/schema.js";
import { decryptSecret } from "../machines/secret-box.js";
import { finishReinstall } from "../revisions/apply.js";
import { INSTALL_IMAGE, INSTALL_SCRIPT, wingsServerConfig } from "../servers/wings.js";
import { sameSecret } from "./auth.js";

// Rotas que o Wings chama no painel (/api/remote/...). O Wings se identifica com
// "Authorization: Bearer <tokenId>.<token>" e lê erros no formato { errors: [...] }.

type MachineRow = typeof machines.$inferSelect;

declare module "fastify" {
  interface FastifyRequest {
    machine: MachineRow | null;
  }
}

function wingsError(reply: FastifyReply, status: number, code: string, detail: string) {
  return reply.code(status).send({ errors: [{ code, status: String(status), detail }] });
}

// Limite por IP contra quem tenta adivinhar tokens; o Wings faz poucas chamadas por minuto.
const rateLimit = { max: 120, timeWindow: "1 minute" };
const ServerParams = Type.Object({ serverId: Type.String({ format: "uuid" }) });
const LiveState = Type.Union([
  Type.Literal("offline"),
  Type.Literal("starting"),
  Type.Literal("running"),
  Type.Literal("stopping"),
]);

export const wingsRemoteRoutes: FastifyPluginAsyncTypebox<{ db: Db; config: Config }> = async (
  app,
  { db, config },
) => {
  app.decorateRequest("machine", null);

  app.addHook("preHandler", async (request: FastifyRequest, reply: FastifyReply) => {
    const match = /^Bearer ([0-9a-f]{16})\.(\S+)$/.exec(request.headers.authorization ?? "");
    if (!match) return wingsError(reply, 401, "nao_autenticado", "Envie o token da máquina.");
    const [, tokenId = "", token = ""] = match;
    const [row] = await db.select().from(machines).where(eq(machines.tokenId, tokenId)).limit(1);
    let valid = false;
    if (row && config.secretKey) {
      try {
        valid = sameSecret(token, decryptSecret(config.secretKey, row.tokenEncrypted, row.tokenId));
      } catch (error) {
        request.log.warn({ err: error, machine: row.name }, "não deu para decifrar o token da máquina");
      }
    }
    if (!row || !valid) return wingsError(reply, 403, "token_invalido", "Token da máquina inválido.");
    request.machine = row;
  });

  const machineId = (request: FastifyRequest) => request.machine?.id ?? "";

  /** Só devolve servidores da máquina que está chamando. */
  async function machineServer(request: FastifyRequest, serverId: string) {
    const [row] = await db
      .select()
      .from(servers)
      .where(and(eq(servers.id, serverId), eq(servers.machineId, machineId(request))))
      .limit(1);
    return row;
  }
  const notFound = (reply: FastifyReply) =>
    wingsError(reply, 404, "nao_encontrado", "Servidor não encontrado.");

  // O Wings pede a lista de servidores desta máquina ao ligar, em páginas (começa pela 0, que vale 1).
  app.get(
    "/servers",
    {
      config: { rateLimit },
      schema: {
        querystring: Type.Object({
          page: Type.Integer({ minimum: 0, default: 0 }),
          per_page: Type.Integer({ minimum: 1, maximum: 500, default: 50 }),
        }),
      },
    },
    async (request) => {
      const { per_page } = request.query;
      const page = Math.max(request.query.page, 1);
      const mine = eq(servers.machineId, machineId(request));
      const [counted] = await db.select({ total: count() }).from(servers).where(mine);
      const total = counted?.total ?? 0;
      const rows = await db
        .select()
        .from(servers)
        .where(mine)
        .orderBy(asc(servers.createdAt), asc(servers.id))
        .limit(per_page)
        .offset((page - 1) * per_page);
      const from = rows.length ? (page - 1) * per_page + 1 : 0;
      return {
        data: rows.map((row) => ({ uuid: row.id, ...wingsServerConfig(row, config) })),
        meta: {
          current_page: page,
          from,
          last_page: Math.max(1, Math.ceil(total / per_page)),
          per_page,
          to: rows.length ? from + rows.length - 1 : 0,
          total,
        },
      };
    },
  );

  app.get(
    "/servers/:serverId",
    { config: { rateLimit }, schema: { params: ServerParams } },
    async (request, reply) => {
      const row = await machineServer(request, request.params.serverId);
      return row ? wingsServerConfig(row, config) : notFound(reply);
    },
  );

  // Script da instalação: baixa o Paper conferindo o SHA-256 e prepara a pasta do servidor.
  app.get(
    "/servers/:serverId/install",
    { config: { rateLimit }, schema: { params: ServerParams } },
    async (request, reply) => {
      const row = await machineServer(request, request.params.serverId);
      if (!row) return notFound(reply);
      return { container_image: INSTALL_IMAGE, entrypoint: "ash", script: INSTALL_SCRIPT };
    },
  );

  app.post(
    "/servers/:serverId/install",
    {
      config: { rateLimit },
      schema: {
        params: ServerParams,
        body: Type.Object({ successful: Type.Boolean(), reinstall: Type.Optional(Type.Boolean()) }),
      },
    },
    async (request, reply) => {
      const row = await machineServer(request, request.params.serverId);
      if (!row) return notFound(reply);
      const { successful } = request.body;
      if (row.pendingRevision !== null && request.machine && config.secretKey) {
        // Troca do jar de uma revisão nova (E2-02); um erro aqui não muda a resposta ao Wings.
        const target = { server: row, machine: request.machine, key: config.secretKey };
        await finishReinstall(db, target, successful, request.log);
        return reply.code(204).send();
      }
      const state = successful ? "offline" : "install_failed";
      await db.update(servers).set({ state }).where(eq(servers.id, row.id));
      return reply.code(204).send();
    },
  );

  // O Wings avisa cada mudança de estado do container (ligando, ligado, desligando, desligado).
  app.post(
    "/servers/:serverId/container/status",
    {
      config: { rateLimit },
      schema: {
        params: ServerParams,
        body: Type.Object({
          data: Type.Object({ previous_state: Type.Optional(Type.String()), new_state: LiveState }),
        }),
      },
    },
    async (request, reply) => {
      const row = await machineServer(request, request.params.serverId);
      if (!row) return notFound(reply);
      if (row.state !== "installing" && row.state !== "install_failed") {
        await db.update(servers).set({ state: request.body.data.new_state }).where(eq(servers.id, row.id));
      }
      return reply.code(204).send();
    },
  );

  // O Wings avisa quando termina um backup. Responder erro faz o Wings apagar o arquivo, então
  // só um backup que o painel não conhece (ou de outra máquina) recebe 404.
  app.post(
    "/backups/:backupId",
    {
      config: { rateLimit },
      schema: {
        params: Type.Object({ backupId: Type.String({ format: "uuid" }) }),
        body: Type.Object({
          successful: Type.Boolean(),
          checksum: Type.Optional(Type.String({ maxLength: 200 })),
          checksum_type: Type.Optional(Type.String({ maxLength: 20 })),
          size: Type.Optional(Type.Integer({ minimum: 0 })),
        }),
      },
    },
    async (request, reply) => {
      if (!request.machine || !config.secretKey) return notFound(reply);
      const target = { machine: request.machine, key: config.secretKey };
      const known = await finishBackup(db, target, request.params.backupId, request.body, request.log);
      if (!known) return wingsError(reply, 404, "nao_encontrado", "Backup não encontrado.");
      return reply.code(204).send();
    },
  );

  // O Wings avisa quando termina de restaurar um backup (o servidor já saiu da suspensão).
  app.post(
    "/backups/:backupId/restore",
    {
      config: { rateLimit },
      schema: {
        params: Type.Object({ backupId: Type.String({ format: "uuid" }) }),
        body: Type.Object({ successful: Type.Boolean() }),
      },
    },
    async (request, reply) => {
      if (!request.machine || !config.secretKey) return notFound(reply);
      const target = { machine: request.machine, key: config.secretKey };
      const { backupId } = request.params;
      const known = await finishRestore(db, target, backupId, request.body.successful, request.log);
      if (!known) return wingsError(reply, 404, "nao_encontrado", "Backup não encontrado.");
      return reply.code(204).send();
    },
  );

  // O Wings avisa, depois de ligar, que instalações interrompidas não vão terminar.
  app.post("/servers/reset", { config: { rateLimit } }, async (request, reply) => {
    const installing = and(eq(servers.machineId, machineId(request)), eq(servers.state, "installing"));
    await db
      .update(servers)
      .set({ state: "install_failed" })
      .where(and(installing, isNull(servers.pendingRevision)));
    // Troca do jar interrompida: o jar antigo ficou, o servidor volta para a revisão aplicada.
    const swaps = await db
      .select()
      .from(servers)
      .where(and(installing, isNotNull(servers.pendingRevision)));
    for (const row of swaps) {
      if (!request.machine || !config.secretKey) break;
      await finishReinstall(
        db,
        { server: row, machine: request.machine, key: config.secretKey },
        false,
        request.log,
      );
    }
    return reply.code(204).send();
  });
};
