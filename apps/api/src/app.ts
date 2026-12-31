import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import websocket from "@fastify/websocket";
import { sql } from "drizzle-orm";
import Fastify from "fastify";
import type { Config } from "./config.js";
import { type Db, isDbUnavailable } from "./db/client.js";
import { allowlistRoutes } from "./routes/allowlist.js";
import { authRoutes } from "./routes/auth.js";
import { backupRoutes } from "./routes/backups.js";
import { consoleRoutes } from "./routes/console.js";
import { draftRoutes } from "./routes/drafts.js";
import { fileRoutes } from "./routes/files.js";
import { machineRoutes } from "./routes/machines.js";
import { publishRoutes } from "./routes/publish.js";
import { revisionRoutes } from "./routes/revisions.js";
import { serverRoutes } from "./routes/servers.js";
import { wingsRemoteRoutes } from "./routes/wings-remote.js";

export async function buildApp({ config, db }: { config: Config; db: Db }) {
  const app = Fastify({
    logger: {
      level: config.logLevel,
      redact: ["req.headers.cookie", "req.headers.authorization", 'res.headers["set-cookie"]'],
    },
  }).withTypeProvider<TypeBoxTypeProvider>();

  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  // Console (E1-10): mensagens do navegador são comandos curtos.
  await app.register(websocket, { options: { maxPayload: 4096 } });

  app.setErrorHandler((error: { validation?: unknown; statusCode?: number }, request, reply) => {
    if (error.validation) {
      return reply.code(400).send({ error: "dados_invalidos", message: "Confira os dados enviados." });
    }
    if (error.statusCode === 429) {
      return reply
        .code(429)
        .send({ error: "muitas_tentativas", message: "Espere um minuto e tente de novo." });
    }
    if (error.statusCode === 413) {
      return reply.code(413).send({ error: "envio_grande", message: "O envio passa do limite permitido." });
    }
    if (error.statusCode && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: "requisicao_invalida", message: "Pedido inválido." });
    }
    if (isDbUnavailable(error)) {
      request.log.warn("banco de dados indisponível");
      return reply.code(503).header("retry-after", "5").send({
        error: "banco_indisponivel",
        message: "O banco de dados está fora do ar. Tente de novo em alguns segundos.",
      });
    }
    request.log.error("falha interna ao processar pedido");
    return reply.code(500).send({ error: "erro_interno", message: "Algo deu errado no servidor." });
  });

  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: "nao_encontrado", message: "Rota não encontrada." }),
  );

  app.get("/api/v1/health", async () => {
    await db.execute(sql`select 1`);
    return { status: "ok" };
  });

  await app.register(authRoutes, { prefix: "/api/v1/auth", db, config });
  await app.register(machineRoutes, { prefix: "/api/v1/machines", db, config });
  await app.register(serverRoutes, { prefix: "/api/v1", db, config });
  await app.register(consoleRoutes, { prefix: "/api/v1", db, config });
  await app.register(fileRoutes, { prefix: "/api/v1", db, config });
  await app.register(allowlistRoutes, { prefix: "/api/v1", db, config });
  await app.register(revisionRoutes, { prefix: "/api/v1", db, config });
  await app.register(draftRoutes, { prefix: "/api/v1", db, config });
  await app.register(publishRoutes, { prefix: "/api/v1", db, config });
  await app.register(backupRoutes, { prefix: "/api/v1", db, config });
  await app.register(wingsRemoteRoutes, { prefix: "/api/remote", db, config });
  return app;
}
