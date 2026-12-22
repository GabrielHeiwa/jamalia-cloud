import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import { eq } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import { findSessionUser, SESSION_COOKIE } from "../auth/sessions.js";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { machines, servers } from "../db/schema.js";
import { wingsUrl } from "../machines/monitor.js";
import { decryptSecret } from "../machines/secret-box.js";
import { type ConsoleFrame, relayWingsConsole, wingsConsoleToken } from "../servers/console.js";
import { isLiveState, publicState } from "./servers.js";

type Target = { server: typeof servers.$inferSelect; machine: typeof machines.$inferSelect };

declare module "fastify" {
  interface FastifyRequest {
    consoleTarget: Target | null;
  }
}

// Códigos de fechamento do contrato (openapi.yaml, Console).
const CLOSE_NO_SESSION = 4401;
const CLOSE_NOT_FOUND = 4404;
const CLOSE_MACHINE_DOWN = 4502;
const SESSION_RECHECK_MS = 60_000;
// UUID de verdade (8-4-4-4-12). Só "36 caracteres" deixava passar 36 traços, e o banco dava erro 500.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Aceita só o painel configurado ou o próprio endereço da API; bloqueia sites de fora (CSWSH). */
export function allowedOrigin(config: Config, origin: string | undefined, host: string | undefined) {
  if (!origin) return false;
  if (config.panelOrigins.includes(origin)) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

// E1-10: console ao vivo. Repassa o console do Wings para o navegador, com sessão e origem conferidas.
export const consoleRoutes: FastifyPluginAsyncTypebox<{ db: Db; config: Config }> = async (
  app,
  { db, config },
) => {
  app.decorateRequest("user", null);
  app.decorateRequest("consoleTarget", null);

  async function findTarget(id: string) {
    const [found] = await db
      .select({ server: servers, machine: machines })
      .from(servers)
      .innerJoin(machines, eq(servers.machineId, machines.id))
      .where(eq(servers.id, id))
      .limit(1);
    return found ?? null;
  }

  app.get(
    "/servers/:serverId/console",
    {
      websocket: true,
      schema: { params: Type.Object({ serverId: Type.String() }) },
      // Antes do upgrade: origem errada nem abre a conexão. Sessão e servidor são conferidos aqui
      // e, se faltarem, a conexão fecha com 4401 ou 4404 antes de qualquer dado.
      preValidation: async (request: FastifyRequest, reply: FastifyReply) => {
        if (!allowedOrigin(config, request.headers.origin, request.headers.host)) {
          return reply.code(403).send({ error: "origem_invalida", message: "Abra o console pelo painel." });
        }
        const token = request.cookies[SESSION_COOKIE];
        request.user = token ? await findSessionUser(db, token) : null;
        const { serverId } = request.params as { serverId: string };
        if (request.user && UUID.test(serverId)) request.consoleTarget = await findTarget(serverId);
      },
    },
    (socket, request) => {
      if (!request.user) return socket.close(CLOSE_NO_SESSION, "Entre no painel");
      const target = request.consoleTarget;
      if (!target) return socket.close(CLOSE_NOT_FOUND, "Servidor não encontrado");
      const key = config.secretKey;
      if (!key) return socket.close(CLOSE_MACHINE_DOWN, "Chave do painel não configurada");
      const { server, machine } = target;
      const userId = request.user.id;
      const cookie = request.cookies[SESSION_COOKIE] ?? "";
      const send = (frame: ConsoleFrame) => {
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(frame));
      };
      const stateFor = async (live: string) => {
        const [row] = await db.select().from(servers).where(eq(servers.id, server.id)).limit(1);
        return row ? publicState(row, isLiveState(live) ? live : undefined) : "offline";
      };

      send({ type: "state", state: publicState(server) });
      const relay = relayWingsConsole({
        url: wingsUrl(machine, `/api/servers/${server.id}/ws`).replace(/^http/, "ws"),
        origin: config.wingsPanelUrl,
        token: () =>
          wingsConsoleToken(decryptSecret(key, machine.tokenEncrypted, machine.tokenId), server.id, userId),
        stateFor,
        send,
        onDown: (reason) => {
          request.log.warn({ server: server.id, reason }, "console do Wings indisponível");
          socket.close(CLOSE_MACHINE_DOWN, "Máquina sem resposta");
        },
      });

      // Sessão encerrada (sair, expirou) fecha o console também.
      const recheck = setInterval(async () => {
        if (!(await findSessionUser(db, cookie).catch(() => null)))
          socket.close(CLOSE_NO_SESSION, "Sessão encerrada");
      }, SESSION_RECHECK_MS);

      const fail = (error: string, message: string) => send({ type: "error", error, message });
      socket.on("message", (data) => {
        let command: unknown;
        try {
          const message = JSON.parse(String(data)) as { type?: unknown; command?: unknown };
          command = message.type === "command" ? message.command : undefined;
        } catch {}
        // Um comando por vez, numa linha só: quebra de linha mandaria um segundo comando escondido.
        if (typeof command !== "string" || !command.trim() || command.length > 1000 || /[\r\n]/.test(command))
          return fail("mensagem_invalida", "Envie um comando de uma linha.");
        if (relay.live !== "running")
          return fail("servidor_desligado", "Ligue o servidor para mandar comandos.");
        relay.command(command.trim());
      });
      socket.on("close", () => {
        clearInterval(recheck);
        relay.close();
      });
    },
  );
};
