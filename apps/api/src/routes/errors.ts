import { Type } from "@sinclair/typebox";
import type { FastifyReply } from "fastify";

/** Formato de erro de toda a API: código estável para o painel e mensagem em português. */
export const ErrorBody = Type.Object({ error: Type.String(), message: Type.String() });

export function apiError(reply: FastifyReply, status: number, error: string, message: string) {
  return reply.code(status).send({ error, message });
}

/** Enquanto um backup é restaurado, nada mais mexe no servidor (ligar, publicar, voltar, backup). */
export const restoringNow = (reply: FastifyReply) =>
  apiError(reply, 409, "restauracao_em_andamento", "Um backup está sendo restaurado. Espere terminar.");
