import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { listVersions, PaperUnavailable } from "../servers/paper.js";
import { requireUser } from "./auth.js";
import { apiError, ErrorBody } from "./errors.js";

export const serverRoutes: FastifyPluginAsyncTypebox<{ db: Db; config: Config }> = async (
  app,
  { db, config },
) => {
  app.decorateRequest("user", null);
  app.addHook("preHandler", requireUser(db));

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
};
