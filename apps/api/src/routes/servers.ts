import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { type TSchema, Type } from "@sinclair/typebox";
import { and, desc, eq, or } from "drizzle-orm";
import type { FastifyReply } from "fastify";
import { isRestoring } from "../backups/backups.js";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { machines, type serverStates, servers } from "../db/schema.js";
import { RevisionRepos } from "../revisions/git.js";
import { reservedOn, withMachineLocked } from "../servers/memory.js";
import { JAVA_IMAGES, latestBuild, listVersions, PaperUnavailable } from "../servers/paper.js";
import { portInUse } from "../servers/ports.js";
import { eulaFile, WingsRejected, WingsUnavailable, wingsFetch } from "../servers/wings.js";
import { requireUser } from "./auth.js";
import { apiError, ErrorBody, restoringNow } from "./errors.js";

type ServerRow = typeof servers.$inferSelect;
type MachineRow = typeof machines.$inferSelect;
/** Estados que o Wings informa para um servidor já instalado. */
export type LiveState = "offline" | "starting" | "running" | "stopping";

const Nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()]);
const ServerState = Type.Union([
  Type.Literal("installing"),
  Type.Literal("install_failed"),
  Type.Literal("awaiting_eula"),
  Type.Literal("offline"),
  Type.Literal("starting"),
  Type.Literal("running"),
  Type.Literal("stopping"),
]);
const Server = Type.Object({
  id: Type.String(),
  name: Type.String(),
  machineId: Type.String(),
  game: Type.Literal("minecraft-java"),
  flavor: Type.Literal("paper"),
  minecraftVersion: Type.String(),
  memoryMb: Type.Integer(),
  port: Type.Integer(),
  joinAddress: Type.String(),
  state: ServerState,
  eulaAcceptedAt: Nullable(Type.String()),
  createdAt: Type.String(),
});
const NewServer = Type.Object(
  {
    machineId: Type.String({ format: "uuid" }),
    name: Type.String({ minLength: 1, maxLength: 64, pattern: "^[^\\x00-\\x1f]+$" }),
    minecraftVersion: Type.String({ minLength: 1, maxLength: 16 }),
    memoryMb: Type.Integer({ minimum: 1024, maximum: 65536 }),
    port: Type.Integer({ minimum: 1024, maximum: 65535 }),
    eulaAccepted: Type.Boolean(),
  },
  { additionalProperties: false },
);
const Params = Type.Object({ serverId: Type.String({ format: "uuid" }) });
const Errors = {
  401: ErrorBody,
  404: ErrorBody,
  409: ErrorBody,
  422: ErrorBody,
  502: ErrorBody,
  503: ErrorBody,
};

/**
 * Estado que o painel mostra. Sem o aceite da EULA o servidor não liga, então "desligado"
 * vira "awaiting_eula" para a tela pedir o aceite ao dono (E1-08).
 */
export function publicState(
  row: ServerRow,
  live?: LiveState,
): (typeof serverStates)[number] | "awaiting_eula" {
  if (row.state === "installing" || row.state === "install_failed") return row.state;
  const state = live ?? row.state;
  return !row.eulaAcceptedAt && state === "offline" ? "awaiting_eula" : state;
}

function toServer(row: ServerRow, machine: Pick<MachineRow, "address">, live?: LiveState) {
  return {
    id: row.id,
    name: row.name,
    machineId: row.machineId,
    game: "minecraft-java" as const,
    flavor: "paper" as const,
    minecraftVersion: row.minecraftVersion,
    memoryMb: row.memoryMb,
    port: row.port,
    joinAddress: `${machine.address}:${row.port}`,
    state: publicState(row, live),
    eulaAcceptedAt: row.eulaAcceptedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export const machineDown = (reply: FastifyReply) =>
  apiError(reply, 502, "maquina_indisponivel", "A máquina não respondeu. Confira se o Wings está ligado.");

export const isLiveState = (value: unknown): value is LiveState =>
  value === "offline" || value === "starting" || value === "running" || value === "stopping";

export const serverRoutes: FastifyPluginAsyncTypebox<{ db: Db; config: Config }> = async (
  app,
  { db, config },
) => {
  app.decorateRequest("user", null);
  app.addHook("preHandler", requireUser(db));

  /**
   * Algum programa já ouve nessa porta na máquina? O Wings local roda no Docker desta máquina e é
   * conferido por PORT_CHECK_HOST; máquinas de fora, pelo endereço do Wings delas.
   */
  async function busyOnMachine(machine: MachineRow, port: number) {
    if (!config.portCheckHost) return false;
    const host = machine.wingsHost === config.wingsHost ? config.portCheckHost : machine.wingsHost;
    return (await portInUse(host, port)) === true;
  }

  async function findServer(id: string) {
    const [found] = await db
      .select({ server: servers, machine: machines })
      .from(servers)
      .innerJoin(machines, eq(servers.machineId, machines.id))
      .where(eq(servers.id, id))
      .limit(1);
    return found;
  }

  /** Erros do Wings viram 502; os demais seguem para o tratador geral. */
  async function onWings<T>(reply: FastifyReply, call: () => Promise<T>): Promise<T | FastifyReply> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof WingsUnavailable || error instanceof WingsRejected) {
        reply.log.warn({ err: error }, "pedido ao Wings falhou");
        return machineDown(reply);
      }
      throw error;
    }
  }

  app.get(
    "/catalog/minecraft-versions",
    {
      schema: {
        response: {
          200: Type.Object({
            versions: Type.Array(Type.Object({ version: Type.String(), javaVersion: Type.Integer() })),
          }),
          401: ErrorBody,
          502: ErrorBody,
        },
      },
    },
    async (_request, reply) => {
      try {
        return { versions: await listVersions(config.paperApiUrl) };
      } catch (error) {
        if (!(error instanceof PaperUnavailable)) throw error;
        return apiError(reply, 502, "paper_indisponivel", "A lista de versões do Paper não respondeu.");
      }
    },
  );

  // Porta que o formulário sugere: a primeira livre no painel e na máquina, a partir de 25565.
  app.get(
    "/machines/:machineId/free-port",
    {
      schema: {
        params: Type.Object({ machineId: Type.String({ format: "uuid" }) }),
        response: {
          200: Type.Object({ port: Type.Integer() }),
          401: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { machineId } = request.params;
      const [machine] = await db.select().from(machines).where(eq(machines.id, machineId)).limit(1);
      if (!machine) return apiError(reply, 404, "nao_encontrado", "Máquina não encontrada.");
      const rows = await db
        .select({ port: servers.port })
        .from(servers)
        .where(eq(servers.machineId, machineId));
      const used = new Set([machine.wingsPort, machine.sftpPort, ...rows.map((row) => row.port)]);
      const last = Math.min(config.firstGamePort + 100, 65535);
      for (let port = config.firstGamePort; port <= last; port++) {
        if (!used.has(port) && !(await busyOnMachine(machine, port))) return { port };
      }
      return apiError(
        reply,
        409,
        "sem_porta_livre",
        "Não há porta livre perto da 25565. Digite outra porta.",
      );
    },
  );

  app.get(
    "/servers",
    { schema: { response: { 200: Type.Object({ servers: Type.Array(Server) }), 401: ErrorBody } } },
    async () => {
      const rows = await db
        .select({ server: servers, machine: machines })
        .from(servers)
        .innerJoin(machines, eq(servers.machineId, machines.id))
        .orderBy(desc(servers.createdAt));
      return { servers: rows.map(({ server, machine }) => toServer(server, machine)) };
    },
  );

  app.post(
    "/servers",
    { schema: { body: NewServer, response: { 202: Server, ...Errors } } },
    async (request, reply) => {
      const { machineId, name, minecraftVersion, memoryMb, port, eulaAccepted } = request.body;
      const key = config.secretKey;
      if (!key) {
        return apiError(
          reply,
          503,
          "chave_nao_configurada",
          "Defina JAMALIA_SECRET_KEY no .env e reinicie a API.",
        );
      }
      if (!name.trim()) return apiError(reply, 400, "dados_invalidos", "Dê um nome ao servidor.");
      const [machine] = await db.select().from(machines).where(eq(machines.id, machineId)).limit(1);
      if (!machine) return apiError(reply, 404, "nao_encontrado", "Máquina não encontrada.");

      const [taken] = await db
        .select({ name: servers.name })
        .from(servers)
        .where(or(eq(servers.name, name), and(eq(servers.machineId, machineId), eq(servers.port, port))))
        .limit(1);
      if (taken?.name === name)
        return apiError(reply, 409, "nome_em_uso", "Já existe um servidor com esse nome.");
      if (taken || port === machine.wingsPort || port === machine.sftpPort) {
        return apiError(reply, 409, "porta_em_uso", "Essa porta já está em uso nessa máquina.");
      }
      if (await busyOnMachine(machine, port)) {
        return apiError(reply, 409, "porta_em_uso", "Outro programa já usa essa porta na máquina.");
      }
      const noMemory = () =>
        apiError(reply, 409, "memoria_insuficiente", "A máquina não tem memória livre para esse servidor.");
      const total = machine.memoryTotalMb;
      if (total !== null && (await reservedOn(db, machineId)) + memoryMb > total) return noMemory();

      let build: Awaited<ReturnType<typeof latestBuild>>;
      let image: string | undefined;
      try {
        const version = (await listVersions(config.paperApiUrl)).find((v) => v.version === minecraftVersion);
        image = version && JAVA_IMAGES[version.javaVersion];
        build = image ? await latestBuild(config.paperApiUrl, minecraftVersion) : null;
      } catch (error) {
        if (!(error instanceof PaperUnavailable)) throw error;
        return apiError(reply, 502, "paper_indisponivel", "A API do Paper não respondeu. Tente de novo.");
      }
      if (!build || !image) {
        return apiError(reply, 400, "versao_indisponivel", "Essa versão do Minecraft não está disponível.");
      }

      const acceptedAt = eulaAccepted ? new Date() : null;
      // A memória pode ter sido reservada enquanto o Paper respondia: confere e grava com a máquina travada.
      const created = await withMachineLocked(db, machineId, memoryMb, undefined, async (tx) => {
        const [row] = await tx
          .insert(servers)
          .values({
            machineId,
            name,
            minecraftVersion,
            paperBuild: build.build,
            jarUrl: build.url,
            jarSha256: build.sha256,
            image,
            memoryMb,
            port,
            eulaAcceptedAt: acceptedAt,
            eulaAcceptedBy: acceptedAt ? (request.user?.id ?? null) : null,
          })
          .onConflictDoNothing()
          .returning();
        return row;
      });
      if (created === "sem_memoria") return noMemory();
      const row = created;
      if (!row)
        return apiError(reply, 409, "porta_em_uso", "Nome ou porta acabaram de ser usados. Tente de novo.");

      // O Wings busca a configuração em /api/remote/servers/{uuid}, instala e, com a EULA aceita, liga.
      try {
        await wingsFetch(machine, key, "/api/servers", {
          method: "POST",
          json: { uuid: row.id, start_on_completion: eulaAccepted },
        });
      } catch (error) {
        await db.delete(servers).where(eq(servers.id, row.id));
        if (error instanceof WingsUnavailable || error instanceof WingsRejected) {
          request.log.warn({ err: error }, "o Wings não criou o servidor");
          return machineDown(reply);
        }
        throw error;
      }
      return reply.code(202).send(toServer(row, machine));
    },
  );

  app.get(
    "/servers/:serverId",
    { schema: { params: Params, response: { 200: Server, 401: ErrorBody, 404: ErrorBody } } },
    async (request, reply) => {
      const found = await findServer(request.params.serverId);
      if (!found) return apiError(reply, 404, "nao_encontrado", "Servidor não encontrado.");
      const { server, machine } = found;
      let live: LiveState | undefined;
      if (config.secretKey && server.state !== "installing" && server.state !== "install_failed") {
        try {
          const response = await wingsFetch(machine, config.secretKey, `/api/servers/${server.id}`, {
            timeoutMs: 3_000,
          });
          const state = ((await response.json()) as { state?: unknown }).state;
          if (isLiveState(state)) live = state;
        } catch (error) {
          // Sem resposta do Wings, mostra o último estado que ele avisou.
          request.log.debug({ err: error }, "estado ao vivo indisponível");
        }
      }
      if (live && live !== server.state) {
        await db.update(servers).set({ state: live }).where(eq(servers.id, server.id));
      }
      return toServer(server, machine, live);
    },
  );

  app.post(
    "/servers/:serverId/power",
    {
      schema: {
        params: Params,
        body: Type.Object(
          { action: Type.Union([Type.Literal("start"), Type.Literal("stop"), Type.Literal("restart")]) },
          { additionalProperties: false },
        ),
        response: { 202: Type.Null(), ...Errors },
      },
    },
    async (request, reply) => {
      const key = config.secretKey;
      const found = await findServer(request.params.serverId);
      if (!found) return apiError(reply, 404, "nao_encontrado", "Servidor não encontrado.");
      const { server, machine } = found;
      if (server.state === "installing") {
        return apiError(reply, 409, "servidor_instalando", "Espere a instalação terminar.");
      }
      if (server.state === "install_failed") {
        return apiError(
          reply,
          409,
          "instalacao_falhou",
          "A instalação falhou. Apague e crie o servidor de novo.",
        );
      }
      if (await isRestoring(db, server.id)) return restoringNow(reply);
      const { action } = request.body;
      if (action !== "stop" && !server.eulaAcceptedAt) {
        return apiError(reply, 409, "eula_pendente", "Aceite a EULA do Minecraft para ligar o servidor.");
      }
      if (!key) return machineDown(reply);
      const sent = await onWings(reply, () =>
        wingsFetch(machine, key, `/api/servers/${server.id}/power`, { method: "POST", json: { action } }),
      );
      if (!(sent instanceof Response)) return sent;
      return reply.code(202).send(null);
    },
  );

  // E1-08: o dono aceita a EULA depois de criar; a API grava o eula.txt e liga o servidor.
  app.post(
    "/servers/:serverId/eula",
    {
      schema: {
        params: Params,
        body: Type.Object({ accepted: Type.Boolean() }, { additionalProperties: false }),
        response: { 202: Server, ...Errors },
      },
    },
    async (request, reply) => {
      const key = config.secretKey;
      const found = await findServer(request.params.serverId);
      if (!found) return apiError(reply, 404, "nao_encontrado", "Servidor não encontrado.");
      const { server, machine } = found;
      if (!request.body.accepted) {
        return apiError(
          reply,
          422,
          "eula_nao_aceita",
          "Sem aceitar a EULA do Minecraft o servidor não liga.",
        );
      }
      if (server.state === "installing") {
        return apiError(reply, 409, "servidor_instalando", "Espere a instalação terminar.");
      }
      if (server.state === "install_failed") {
        return apiError(
          reply,
          409,
          "instalacao_falhou",
          "A instalação falhou. Apague e crie o servidor de novo.",
        );
      }
      if (!key) return machineDown(reply);
      const acceptedAt = server.eulaAcceptedAt ?? new Date();
      const written = await onWings(reply, () =>
        wingsFetch(machine, key, `/api/servers/${server.id}/files/write?file=eula.txt`, {
          method: "POST",
          body: eulaFile(acceptedAt),
          headers: { "content-type": "text/plain; charset=utf-8" },
        }),
      );
      if (!(written instanceof Response)) return written;
      const [updated] = await db
        .update(servers)
        .set({
          eulaAcceptedAt: acceptedAt,
          eulaAcceptedBy: server.eulaAcceptedBy ?? request.user?.id ?? null,
        })
        .where(eq(servers.id, server.id))
        .returning();
      const started = await onWings(reply, () =>
        wingsFetch(machine, key, `/api/servers/${server.id}/power`, {
          method: "POST",
          json: { action: "start" },
        }),
      );
      if (!(started instanceof Response)) return started;
      return reply.code(202).send(toServer(updated ?? server, machine));
    },
  );

  // G-06: sem volta. O dono digita o nome do servidor e a API confere de novo.
  app.delete(
    "/servers/:serverId",
    {
      schema: {
        params: Params,
        querystring: Type.Object({ confirm: Type.String({ maxLength: 64 }) }),
        response: { 204: Type.Null(), ...Errors },
      },
    },
    async (request, reply) => {
      const key = config.secretKey;
      const found = await findServer(request.params.serverId);
      if (!found) return apiError(reply, 404, "nao_encontrado", "Servidor não encontrado.");
      const { server, machine } = found;
      if (request.query.confirm !== server.name) {
        return apiError(reply, 422, "confirmacao_invalida", "Digite o nome exato do servidor para apagar.");
      }
      if (!key) return machineDown(reply);
      try {
        await wingsFetch(machine, key, `/api/servers/${server.id}`, { method: "DELETE", timeoutMs: 60_000 });
      } catch (error) {
        // 404: o Wings já não tem esse servidor; basta apagar do painel.
        if (!(error instanceof WingsRejected && error.status === 404)) {
          if (error instanceof WingsUnavailable || error instanceof WingsRejected) return machineDown(reply);
          throw error;
        }
      }
      await db.delete(servers).where(eq(servers.id, server.id));
      // O histórico de revisões vai junto (no banco, em cascata).
      await new RevisionRepos(config.revisionsDir)
        .remove(server.id)
        .catch((error) => request.log.warn({ err: error }, "não deu para apagar o git de revisões"));
      return reply.code(204).send(null);
    },
  );
};
