import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { sql } from "drizzle-orm";
import Fastify from "fastify";
import type { Config } from "./config.js";
import type { Db } from "./db/client.js";

export async function buildApp({ config, db }: { config: Config; db: Db }) {
  const app = Fastify({
    logger: { level: config.logLevel, redact: ["req.headers.cookie", 'res.headers["set-cookie"]'] },
  }).withTypeProvider<TypeBoxTypeProvider>();

  app.setErrorHandler((error: { validation?: unknown; statusCode?: number }, request, reply) => {
    if (error.validation) {
      return reply.code(400).send({ error: "dados_invalidos", message: "Confira os dados enviados." });
    }
    if (error.statusCode && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: "requisicao_invalida", message: "Pedido inválido." });
    }
    request.log.error(error);
    return reply.code(500).send({ error: "erro_interno", message: "Algo deu errado no servidor." });
  });

  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: "nao_encontrado", message: "Rota não encontrada." }),
  );

  app.get("/api/v1/health", async () => {
    await db.execute(sql`select 1`);
    return { status: "ok" };
  });

  return app;
}
