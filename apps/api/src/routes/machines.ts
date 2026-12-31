import { randomBytes } from "node:crypto";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { type TSchema, Type } from "@sinclair/typebox";
import { and, asc, count, eq, notExists, or, sum } from "drizzle-orm";
import type { FastifyReply } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { machines, serverBackups, servers } from "../db/schema.js";
import { decryptSecret, encryptSecret } from "../machines/secret-box.js";
import { trimDir, wingsConfigYaml } from "../machines/wings-config.js";
import { applied, heldMb, withApplied } from "../servers/memory.js";
import { requireUser } from "./auth.js";
import { apiError, ErrorBody } from "./errors.js";

type MachineRow = typeof machines.$inferSelect;

/** A máquina conta como "respondendo" se o Wings respondeu ao painel há no máximo 30 s. */
const ONLINE_WINDOW_MS = 30_000;

const Host = Type.String({ minLength: 1, maxLength: 253, pattern: "^[A-Za-z0-9.:-]+$" });
const Port = Type.Integer({ minimum: 1, maximum: 65535 });
const Nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()]);
// Caminho absoluto, sem "..", sem pasta oculta, sem espaço: o mesmo vale dentro e fora do container.
const Dir = Type.String({ maxLength: 200, pattern: "^(/[A-Za-z0-9_][A-Za-z0-9._-]*)+/?$" });
const BackupDir = Nullable(Dir);
const NewMachine = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 64, pattern: "^[^\\x00-\\x1f]+$" }),
    address: Host,
    wingsHost: Host,
    wingsPort: Port,
    sftpPort: Port,
    dataDir: Dir,
    backupDir: Type.Optional(BackupDir),
  },
  { additionalProperties: false },
);
const Machine = Type.Object({
  id: Type.String(),
  name: Type.String(),
  address: Type.String(),
  status: Type.Union([Type.Literal("online"), Type.Literal("offline")]),
  lastSeenAt: Nullable(Type.String()),
  wingsVersion: Nullable(Type.String()),
  memoryTotalMb: Nullable(Type.Integer()),
  memoryReservedMb: Type.Integer(),
  diskFreeMb: Nullable(Type.Integer()),
  serverCount: Type.Integer(),
  wingsHost: Type.String(),
  wingsPort: Type.Integer(),
  sftpPort: Type.Integer(),
  dataDir: Type.String(),
  backupDir: Nullable(Type.String()),
});
const Params = Type.Object({ machineId: Type.String({ format: "uuid" }) });

interface Usage {
  memoryReservedMb: number;
  serverCount: number;
}
const noUsage: Usage = { memoryReservedMb: 0, serverCount: 0 };

function toMachine(row: MachineRow, usage: Usage = noUsage, now = Date.now()) {
  const online = row.lastSeenAt !== null && now - row.lastSeenAt.getTime() <= ONLINE_WINDOW_MS;
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    status: online ? ("online" as const) : ("offline" as const),
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    wingsVersion: row.wingsVersion,
    memoryTotalMb: row.memoryTotalMb,
    memoryReservedMb: usage.memoryReservedMb,
    diskFreeMb: row.diskFreeMb,
    serverCount: usage.serverCount,
    wingsHost: row.wingsHost,
    wingsPort: row.wingsPort,
    sftpPort: row.sftpPort,
    dataDir: row.dataDir,
    backupDir: row.backupDir,
  };
}

const inside = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`);

/**
 * Pasta dos backups escolhida (E2-09): fora de `dataDir`, onde o Wings guarda mundos e logs, e
 * sem conter `dataDir`, para não montar no Wings mais do que o preciso. A padrão,
 * `<dataDir>/backups`, fica `null`. Devolve `false` se a pasta não serve.
 */
export function chosenBackupDir(dataDir: string, backupDir: string | null | undefined) {
  if (!backupDir) return null;
  const dir = trimDir(backupDir);
  const data = trimDir(dataDir);
  if (dir === `${data}/backups`) return null;
  if (inside(dir, data) || inside(data, dir)) return false;
  return dir;
}

const badBackupDir = (reply: FastifyReply) =>
  apiError(reply, 400, "caminho_invalido", "Escolha para os backups uma pasta fora da pasta do Wings.");

const missingKey = (reply: FastifyReply) =>
  apiError(reply, 503, "chave_nao_configurada", "Defina JAMALIA_SECRET_KEY no .env e reinicie a API.");

export const machineRoutes: FastifyPluginAsyncTypebox<{ db: Db; config: Config }> = async (
  app,
  { db, config },
) => {
  app.decorateRequest("user", null);
  app.addHook("preHandler", requireUser(db));

  /** Memória reservada (a mesma conta de criar e publicar) e quantidade de servidores, por máquina. */
  async function usageByMachine(machineId?: string) {
    const rows = await db
      .select({
        machineId: servers.machineId,
        memoryReservedMb: sum(heldMb).mapWith(Number),
        serverCount: count(),
      })
      .from(servers)
      .leftJoin(applied, withApplied)
      .where(machineId ? eq(servers.machineId, machineId) : undefined)
      .groupBy(servers.machineId);
    return new Map(rows.map((row) => [row.machineId, row]));
  }

  async function findMachine(id: string) {
    const [row] = await db.select().from(machines).where(eq(machines.id, id)).limit(1);
    return row;
  }

  app.get(
    "/",
    { schema: { response: { 200: Type.Object({ machines: Type.Array(Machine) }), 401: ErrorBody } } },
    async () => {
      const [rows, usage] = await Promise.all([
        db.select().from(machines).orderBy(asc(machines.name)),
        usageByMachine(),
      ]);
      return { machines: rows.map((row) => toMachine(row, usage.get(row.id))) };
    },
  );

  app.post(
    "/",
    {
      schema: {
        body: NewMachine,
        response: {
          201: Type.Object({ machine: Machine, wingsConfig: Type.String() }),
          401: ErrorBody,
          409: ErrorBody,
          503: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      if (!config.secretKey) return missingKey(reply);
      // Até termos HTTPS, só o Wings local configurado pode receber o token.
      const { name, wingsHost, wingsPort, sftpPort } = request.body;
      if (!name.trim() || wingsHost !== config.wingsHost || wingsPort === sftpPort) {
        return apiError(reply, 400, "dados_invalidos", "Confira nome, endereço local do Wings e portas.");
      }
      const backupDir = chosenBackupDir(request.body.dataDir, request.body.backupDir);
      if (backupDir === false) return badBackupDir(reply);
      const tokenId = randomBytes(8).toString("hex");
      const token = randomBytes(32).toString("hex");
      const [row] = await db
        .insert(machines)
        .values({
          ...request.body,
          backupDir,
          tokenId,
          tokenEncrypted: encryptSecret(config.secretKey, token, tokenId),
        })
        .onConflictDoNothing({ target: machines.name })
        .returning();
      if (!row) return apiError(reply, 409, "maquina_ja_existe", "Já existe uma máquina com esse nome.");
      reply.header("cache-control", "no-store");
      return reply
        .code(201)
        .send({ machine: toMachine(row), wingsConfig: wingsConfigYaml(row, token, config) });
    },
  );

  app.get(
    "/:machineId",
    { schema: { params: Params, response: { 200: Machine, 401: ErrorBody, 404: ErrorBody } } },
    async (request, reply) => {
      const row = await findMachine(request.params.machineId);
      if (!row) return apiError(reply, 404, "nao_encontrado", "Máquina não encontrada.");
      return toMachine(row, (await usageByMachine(row.id)).get(row.id));
    },
  );

  // Devolve de novo o config.yml do Wings, para reinstalar a máquina sem trocar o token.
  app.get(
    "/:machineId/wings-config",
    {
      schema: {
        params: Params,
        response: { 200: Type.String(), 401: ErrorBody, 404: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!config.secretKey) return missingKey(reply);
      const row = await findMachine(request.params.machineId);
      if (!row) return apiError(reply, 404, "nao_encontrado", "Máquina não encontrada.");
      const token = decryptSecret(config.secretKey, row.tokenEncrypted, row.tokenId);
      return reply
        .header("cache-control", "no-store")
        .type("text/yaml; charset=utf-8")
        .send(wingsConfigYaml(row, token, config));
    },
  );

  // Troca a pasta dos backups (E2-09). Só vale depois que o dono troca o config.yml, monta a
  // pasta no Wings e reinicia ele; a API não move os backups que já existem.
  app.put(
    "/:machineId/backup-dir",
    {
      schema: {
        params: Params,
        body: Type.Object({ backupDir: BackupDir }, { additionalProperties: false }),
        response: {
          200: Type.Object({ machine: Machine, wingsConfig: Type.String() }),
          400: ErrorBody,
          401: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
          503: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      if (!config.secretKey) return missingKey(reply);
      const row = await findMachine(request.params.machineId);
      if (!row) return apiError(reply, 404, "nao_encontrado", "Máquina não encontrada.");
      const backupDir = chosenBackupDir(row.dataDir, request.body.backupDir);
      if (backupDir === false) return badBackupDir(reply);
      // Numa instrução só: não troca a pasta se um backup ou uma restauração desta máquina está
      // em andamento, porque o Wings ainda vai gravar ou ler na pasta de agora.
      const busy = db
        .select({ id: serverBackups.id })
        .from(serverBackups)
        .innerJoin(servers, eq(serverBackups.serverId, servers.id))
        .where(
          and(
            eq(servers.machineId, row.id),
            or(eq(serverBackups.status, "creating"), eq(serverBackups.restoreStatus, "restoring")),
          ),
        );
      const [saved] = await db
        .update(machines)
        .set({ backupDir })
        .where(and(eq(machines.id, row.id), notExists(busy)))
        .returning();
      if (!saved) {
        return apiError(
          reply,
          409,
          "backup_em_andamento",
          "Espere o backup ou a restauração desta máquina terminar.",
        );
      }
      const token = decryptSecret(config.secretKey, saved.tokenEncrypted, saved.tokenId);
      reply.header("cache-control", "no-store");
      return {
        machine: toMachine(saved, (await usageByMachine(saved.id)).get(saved.id)),
        wingsConfig: wingsConfigYaml(saved, token, config),
      };
    },
  );
};
