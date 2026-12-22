import { eq } from "drizzle-orm";
import type { FastifyReply } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { machines, servers } from "../db/schema.js";
import { type WingsCall, WingsRejected, WingsUnavailable, wingsFetch } from "../servers/wings.js";
import { apiError } from "./errors.js";
import { machineDown } from "./servers.js";

/** Chama a API do Wings para um servidor: `call("/files/contents?...")`. */
export type ServerCall = (path: string, init?: WingsCall) => Promise<Response>;

/**
 * Acha o servidor e a máquina dele e roda `run` com um atalho para o Wings.
 * Erros do Wings viram respostas claras: 404 (não existe), 400 (caminho que não serve),
 * 409 (instalando) e 502 (máquina fora do ar).
 */
export function serverCalls(db: Db, config: Config) {
  return async function withServer<T>(
    reply: FastifyReply,
    serverId: string,
    run: (call: ServerCall) => Promise<T>,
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
    const { server, machine } = found;
    const call: ServerCall = (path, init) =>
      wingsFetch(machine, key, `/api/servers/${server.id}${path}`, init);
    try {
      return await run(call);
    } catch (error) {
      if (error instanceof WingsRejected && error.status === 404) {
        return apiError(reply, 404, "nao_encontrado", "Arquivo ou pasta não encontrado.");
      }
      if (error instanceof WingsRejected && error.status === 400) {
        return apiError(reply, 400, "caminho_invalido", "Esse caminho não serve para isso.");
      }
      if (error instanceof WingsRejected && error.status === 409) {
        return apiError(reply, 409, "servidor_instalando", "Espere a instalação terminar.");
      }
      if (error instanceof WingsUnavailable || error instanceof WingsRejected) {
        reply.log.warn({ err: error }, "pedido ao Wings falhou");
        return machineDown(reply);
      }
      throw error;
    }
  };
}
