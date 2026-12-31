import { randomUUID } from "node:crypto";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { type Static, Type } from "@sinclair/typebox";
import { eq } from "drizzle-orm";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { type RevisionConfig, serverDrafts, servers } from "../db/schema.js";
import { fingerprint } from "../revisions/compare.js";
import { RevisionRepos } from "../revisions/git.js";
import { isSecretKey, MANAGED_KEYS } from "../revisions/properties.js";
import {
  draftContext,
  latestRevision,
  openSecrets,
  type RevisionRow,
  revisionContext,
  type Secrets,
  sealSecrets,
  serial,
} from "../revisions/store.js";
import { JAVA_IMAGES, latestBuild, listVersions, PaperUnavailable } from "../servers/paper.js";
import { requireUser } from "./auth.js";
import { apiError, ErrorBody } from "./errors.js";
import {
  Comparison,
  Nullable,
  previewOf,
  publicConfig,
  type RevisionTarget,
  ServerConfig,
  withRevisions,
} from "./revisions.js";

const Params = Type.Object({ serverId: Type.String({ format: "uuid" }) });
const Draft = Type.Intersect([
  Comparison,
  Type.Object({
    saved: Type.Boolean(),
    baseRevision: Type.Integer(),
    version: Type.String(),
    config: ServerConfig,
    updatedAt: Nullable(Type.String()),
    updatedBy: Nullable(Type.String()),
  }),
]);
// Tipo duplo em vez de anyOf: o Fastify converte tipos na entrada, e no anyOf o `null` viraria
// 0 (sem limite) ou "" (senha vazia) antes de chegar aqui.
const DraftInput = Type.Object({
  minecraftVersion: Type.String({ minLength: 1, maxLength: 32 }),
  memoryMb: Type.Integer({ minimum: 1024, maximum: 65536 }),
  cpuPercent: Type.Optional(
    Type.Unsafe<number | null>({ type: ["integer", "null"], minimum: 0, maximum: 100_000 }),
  ),
  diskMb: Type.Optional(
    Type.Unsafe<number | null>({ type: ["integer", "null"], minimum: 0, maximum: 100_000_000 }),
  ),
  properties: Type.Record(Type.String(), Type.String({ maxLength: 1000 }), { maxProperties: 200 }),
  secrets: Type.Optional(
    Type.Record(Type.String(), Type.Unsafe<string | null>({ type: ["string", "null"], maxLength: 200 }), {
      maxProperties: 20,
    }),
  ),
});
const Errors = { 401: ErrorBody, 404: ErrorBody, 409: ErrorBody, 502: ErrorBody, 503: ErrorBody };

const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
// Caracteres de controle (o tab passa) estragariam o arquivo, e o NUL nem cabe no banco.
// `{{` abriria um modelo na configuração que o Wings aplica ao server.properties.
// biome-ignore lint/suspicious/noControlCharactersInRegex: recusar esses caracteres é o objetivo.
const badValue = (value: string) => /[\0-\x08\n-\x1f\x7f]/.test(value) || value.includes("{{");
const BAD = "não pode ter quebra de linha, caractere de controle nem {{.";

type DraftRow = typeof serverDrafts.$inferSelect;
type Server = typeof servers.$inferSelect;
/** Versão do rascunho: muda a cada gravação e quando outra revisão é criada ou aplicada. */
export const draftVersion = (current: RevisionRow, applied: number | null, draft: DraftRow | undefined) =>
  fingerprint("rascunho", current.number, applied ?? current.number, draft?.version ?? null);

/** Primeiro problema do rascunho, como [código, mensagem]; null se está tudo certo. */
function problem(input: Static<typeof DraftInput>): [string, string] | null {
  for (const [key, value] of Object.entries(input.properties)) {
    if (!KEY.test(key)) return ["dados_invalidos", "Use só letras, números, ponto, hífen e _ nas chaves."];
    if (MANAGED_KEYS.has(key)) return ["chave_gerenciada", `A chave ${key} é controlada pelo painel.`];
    if (isSecretKey(key)) return ["chave_secreta", `A chave ${key} é uma senha: mande em secrets.`];
    if (badValue(value)) return ["valor_invalido", `O valor de ${key} ${BAD}`];
  }
  for (const [key, value] of Object.entries(input.secrets ?? {})) {
    if (!KEY.test(key) || !isSecretKey(key)) return ["dados_invalidos", "Em secrets vão só senhas."];
    if (MANAGED_KEYS.has(key)) return ["chave_gerenciada", `A chave ${key} é controlada pelo painel.`];
    if (value !== null && badValue(value)) return ["valor_invalido", `A senha ${key} ${BAD}`];
  }
  return null;
}

type Build = Pick<RevisionConfig, "minecraftVersion" | "paperBuild" | "jarUrl" | "jarSha256" | "image">;
const buildOf = ({ minecraftVersion, paperBuild, jarUrl, jarSha256, image }: RevisionConfig): Build => ({
  minecraftVersion,
  paperBuild,
  jarUrl,
  jarSha256,
  image,
});

export const draftRoutes: FastifyPluginAsyncTypebox<{ db: Db; config: Config }> = async (
  app,
  { db, config },
) => {
  app.decorateRequest("user", null);
  app.addHook("preHandler", requireUser(db));
  const deps = { db, config, repos: new RevisionRepos(config.revisionsDir) };

  const secretsOf = (key: Buffer, row: RevisionRow) =>
    openSecrets(key, row.secretsEncrypted, revisionContext(row.serverId, row.number));

  /** O rascunho (ou a revisão atual) com as diferenças e o efeito contado da revisão aplicada. */
  async function draftView({ machine, key, current, ...target }: RevisionTarget) {
    const serverId = target.server.id;
    const server = (await db.select().from(servers).where(eq(servers.id, serverId)))[0] as Server;
    const [draft] = await db.select().from(serverDrafts).where(eq(serverDrafts.serverId, serverId));
    const config = draft?.config ?? current.config;
    const secrets = draft
      ? openSecrets(key, draft.secretsEncrypted, draftContext(serverId))
      : secretsOf(key, current);
    const version = draftVersion(current, server.appliedRevision, draft);
    return {
      ...(await previewOf(db, { server, machine, key, current }, config, secrets, version)),
      saved: Boolean(draft),
      config: publicConfig(config, secrets),
      updatedAt: draft?.updatedAt.toISOString() ?? null,
      updatedBy: draft?.updatedBy ?? null,
    };
  }

  /** Versão, build e imagem de uma versão do Minecraft: a que já se conhece ou a do Paper. */
  async function resolveBuild(version: string, known: RevisionConfig[]): Promise<Build | null> {
    const same = known.find((item) => item.minecraftVersion === version);
    if (same) return buildOf(same);
    const found = (await listVersions(config.paperApiUrl)).find((item) => item.version === version);
    const image = found && JAVA_IMAGES[found.javaVersion];
    const build = image ? await latestBuild(config.paperApiUrl, version) : null;
    if (!image || !build) return null;
    return {
      minecraftVersion: version,
      paperBuild: build.build,
      jarUrl: build.url,
      jarSha256: build.sha256,
      image,
    };
  }

  app.get(
    "/servers/:serverId/draft",
    { schema: { params: Params, response: { 200: Draft, ...Errors } } },
    async (request, reply) => withRevisions(deps, reply, request.params.serverId, draftView),
  );

  app.put(
    "/servers/:serverId/draft",
    { schema: { params: Params, body: DraftInput, response: { 200: Draft, 400: ErrorBody, ...Errors } } },
    async (request, reply) => {
      // O provedor de tipos do Fastify não lê `Type.Unsafe`; o esquema já validou estes campos.
      const input = request.body as Static<typeof DraftInput>;
      const found = problem(input);
      if (found) return apiError(reply, 400, ...found);
      return withRevisions(deps, reply, request.params.serverId, ({ server, key, machine }) =>
        // Na fila do servidor: publicar não lê um rascunho pela metade.
        serial(server.id, async () => {
          const current = (await latestRevision(db, server.id)) as RevisionRow;
          const [draft] = await db.select().from(serverDrafts).where(eq(serverDrafts.serverId, server.id));
          let build: Build | null;
          try {
            build = await resolveBuild(input.minecraftVersion, [
              current.config,
              ...(draft ? [draft.config] : []),
            ]);
          } catch (error) {
            if (!(error instanceof PaperUnavailable)) throw error;
            return apiError(reply, 502, "paper_indisponivel", "A API do Paper não respondeu. Tente de novo.");
          }
          if (!build) {
            return apiError(
              reply,
              400,
              "versao_indisponivel",
              "Essa versão do Minecraft não está disponível.",
            );
          }
          // Senhas: texto define, null apaga, a que não veio fica como estava no rascunho.
          const secrets: Secrets = draft
            ? openSecrets(key, draft.secretsEncrypted, draftContext(server.id))
            : secretsOf(key, current);
          for (const [name, value] of Object.entries(input.secrets ?? {})) {
            if (value === null) delete secrets[name];
            else secrets[name] = value;
          }
          const next: RevisionConfig = {
            ...build,
            memoryMb: input.memoryMb,
            cpuPercent: input.cpuPercent ?? null,
            diskMb: input.diskMb ?? null,
            properties: input.properties,
            plugins: current.config.plugins,
          };
          const values = {
            config: next,
            secretsEncrypted: sealSecrets(key, secrets, draftContext(server.id)),
            updatedBy: request.user?.username ?? null,
            updatedAt: new Date(),
            // Nova a cada gravação, mesmo no mesmo milissegundo ou depois de descartar.
            version: randomUUID(),
          };
          await db
            .insert(serverDrafts)
            .values({ serverId: server.id, ...values })
            .onConflictDoUpdate({ target: serverDrafts.serverId, set: values });
          return draftView({ server, machine, key, current });
        }),
      );
    },
  );

  app.delete(
    "/servers/:serverId/draft",
    { schema: { params: Params, response: { 204: Type.Null(), 401: ErrorBody, 404: ErrorBody } } },
    async (request, reply) => {
      const { serverId } = request.params;
      const [server] = await db.select({ id: servers.id }).from(servers).where(eq(servers.id, serverId));
      if (!server) return apiError(reply, 404, "nao_encontrado", "Servidor não encontrado.");
      await serial(serverId, () => db.delete(serverDrafts).where(eq(serverDrafts.serverId, serverId)));
      return reply.code(204).send(null);
    },
  );
};
