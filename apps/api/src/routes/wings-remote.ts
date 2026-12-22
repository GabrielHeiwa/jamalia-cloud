import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import { eq } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { machines } from "../db/schema.js";
import { decryptSecret } from "../machines/secret-box.js";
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

  // O Wings pede a lista de servidores desta máquina ao ligar, em páginas.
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
      // Ainda não há servidores de jogo (chegam no próximo PR): lista vazia, numa página só.
      const { page, per_page } = request.query;
      return {
        data: [],
        meta: { current_page: Math.max(page, 1), from: 0, last_page: 1, per_page, to: 0, total: 0 },
      };
    },
  );

  // O Wings avisa, depois de ligar, que servidores que estavam instalando ou restaurando
  // backup podem voltar ao normal. Sem servidores, não há nada a mudar.
  app.post("/servers/reset", { config: { rateLimit } }, async (_request, reply) => reply.code(204).send());
};
