import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import multipart from "@fastify/multipart";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import type { FastifyReply } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { maskSecrets } from "../revisions/properties.js";
import { requireUser } from "./auth.js";
import { apiError, ErrorBody } from "./errors.js";
import { serverCalls } from "./server-calls.js";

const MiB = 1024 * 1024;
/** O editor do painel abre texto de até 2 MiB; acima disso, só baixando (E1-11). */
const EDIT_LIMIT = 2 * MiB;
const UPLOAD_LIMIT = 100 * MiB;
// Tipos que o Wings informa para texto: configs, logs, JSON, YAML e scripts.
const TEXT_MIME = /^(text\/|application\/(json|xml|yaml|x-yaml|toml|javascript|x-sh)|inode\/x-empty)/;

const Params = Type.Object({ serverId: Type.String({ format: "uuid" }) });
const FilePath = Type.Object({ path: Type.String({ minLength: 1, maxLength: 1024 }) });
const FileEntry = Type.Object({
  name: Type.String(),
  path: Type.String(),
  type: Type.Union([Type.Literal("file"), Type.Literal("directory")]),
  size: Type.Integer(),
  modifiedAt: Type.Optional(Type.String()),
  editable: Type.Boolean(),
});
const ManagedFile = Type.Object({
  path: Type.String(),
  editIn: Type.Literal("settings"),
  message: Type.String(),
});
const Errors = {
  400: ErrorBody,
  401: ErrorBody,
  404: ErrorBody,
  409: ErrorBody,
  413: ErrorBody,
  415: ErrorBody,
  502: ErrorBody,
  503: ErrorBody,
};

/** Item de pasta como o Wings 1.0.0 devolve em list-directory. */
interface WingsStat {
  name: string;
  modified?: string;
  size: number;
  directory: boolean;
  mime: string;
}

/** "/config//paper.yml" vira "config/paper.yml"; "" é a raiz. Recusa ".." e NUL. */
export function cleanPath(path: string): string | null {
  const parts = path.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.some((part) => part === ".." || part.includes("\0"))) return null;
  return parts.join("/");
}

/** Texto UTF-8 sem NUL; senão null (arquivo binário). */
function textOf(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

// O server.properties da raiz vem das revisões: o editor só lê, e as senhas ficam escondidas.
const PROPERTIES = "server.properties";
const MANAGED = {
  path: `/${PROPERTIES}`,
  editIn: "settings" as const,
  message: "Edite pelas Configurações do servidor.",
};
const managed = (reply: FastifyReply) => apiError(reply, 409, "arquivo_gerenciado", MANAGED.message);

const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const query = (file: string, extra: Record<string, string> = {}) =>
  new URLSearchParams({ file: `/${file}`, ...extra });
const badPath = (reply: FastifyReply) =>
  apiError(reply, 400, "caminho_invalido", "Esse caminho não serve para isso.");
const tooBig = (reply: FastifyReply) =>
  apiError(
    reply,
    413,
    "arquivo_grande",
    "O editor aceita texto de até 2 MiB. Use Baixar para arquivos maiores.",
  );

export const fileRoutes: FastifyPluginAsyncTypebox<{ db: Db; config: Config }> = async (
  app,
  { db, config },
) => {
  app.decorateRequest("user", null);
  // Confere a sessão antes de ler o corpo do pedido.
  app.addHook("onRequest", requireUser(db));
  await app.register(multipart, { limits: { fileSize: UPLOAD_LIMIT, files: 100, fields: 10 } });
  const withServer = serverCalls(db, config);

  app.get(
    "/servers/:serverId/files",
    {
      schema: {
        params: Params,
        querystring: Type.Object({ path: Type.String({ default: "/", maxLength: 1024 }) }),
        response: {
          200: Type.Object({
            path: Type.String(),
            entries: Type.Array(FileEntry),
            managed: Type.Array(ManagedFile),
          }),
          ...Errors,
        },
      },
    },
    async (request, reply) => {
      const dir = cleanPath(request.query.path);
      if (dir === null) return badPath(reply);
      return withServer(reply, request.params.serverId, async (call) => {
        const listed = await call(`/files/list-directory?${new URLSearchParams({ directory: `/${dir}` })}`);
        const stats = (await listed.json()) as WingsStat[];
        const entries = stats.map((stat) => ({
          name: stat.name,
          path: join(dir, stat.name),
          type: stat.directory ? ("directory" as const) : ("file" as const),
          size: stat.directory ? 0 : stat.size,
          ...(stat.modified ? { modifiedAt: stat.modified } : {}),
          editable: !stat.directory && stat.size <= EDIT_LIMIT && TEXT_MIME.test(stat.mime),
        }));
        // Pastas primeiro, depois por nome.
        entries.sort((a, b) =>
          a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1,
        );
        const hasProperties = !dir && entries.some((entry) => entry.path === PROPERTIES);
        return { path: dir || "/", entries, managed: hasProperties ? [MANAGED] : [] };
      });
    },
  );

  app.get(
    "/servers/:serverId/files/content",
    { schema: { params: Params, querystring: FilePath, response: { 200: Type.String(), ...Errors } } },
    async (request, reply) => {
      const file = cleanPath(request.query.path);
      if (!file) return badPath(reply);
      return withServer(reply, request.params.serverId, async (call) => {
        const response = await call(`/files/contents?${query(file)}`);
        if (Number(response.headers.get("content-length")) > EDIT_LIMIT) {
          await response.body?.cancel();
          return tooBig(reply);
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length > EDIT_LIMIT) return tooBig(reply);
        const text = textOf(bytes);
        if (text === null) {
          return apiError(reply, 415, "arquivo_binario", "Este arquivo não é texto. Use Baixar.");
        }
        return reply.type("text/plain; charset=utf-8").send(file === PROPERTIES ? maskSecrets(text) : text);
      });
    },
  );

  app.put(
    "/servers/:serverId/files/content",
    {
      bodyLimit: EDIT_LIMIT,
      schema: {
        params: Params,
        querystring: FilePath,
        body: Type.String(),
        response: { 204: Type.Null(), ...Errors },
      },
    },
    async (request, reply) => {
      const file = cleanPath(request.query.path);
      if (!file) return badPath(reply);
      return withServer(reply, request.params.serverId, async (call) => {
        if (file === PROPERTIES) return managed(reply);
        await call(`/files/write?${query(file)}`, {
          method: "POST",
          body: request.body,
          headers: { "content-type": "application/octet-stream" },
        });
        return reply.code(204).send(null);
      });
    },
  );

  app.post(
    "/servers/:serverId/files/upload",
    {
      schema: {
        params: Params,
        querystring: FilePath,
        response: { 201: Type.Object({ entries: Type.Array(FileEntry) }), ...Errors },
      },
    },
    async (request, reply) => {
      const dir = cleanPath(request.query.path);
      if (dir === null) return badPath(reply);
      if (!request.isMultipart()) {
        return apiError(reply, 400, "sem_arquivos", "Envie os arquivos no campo files.");
      }
      // Lê tudo antes de gravar: se algo falhar, nada vai para o servidor.
      const files: { name: string; data: Buffer }[] = [];
      let problem: "nome" | "grande" | null = null;
      let total = 0;
      for await (const part of request.files()) {
        const name = part.filename;
        const valid =
          part.fieldname === "files" && !!name && !/[/\\\0]/.test(name) && name !== "." && name !== "..";
        if (problem || !valid) {
          problem ??= "nome";
          part.file.resume();
          continue;
        }
        const data = await part.toBuffer();
        total += data.length;
        if (total > UPLOAD_LIMIT) problem = "grande";
        else files.push({ name, data });
      }
      if (problem === "nome") return apiError(reply, 400, "nome_invalido", "Nome de arquivo inválido.");
      if (problem === "grande") return apiError(reply, 413, "envio_grande", "Envie até 100 MiB por vez.");
      if (!files.length) return apiError(reply, 400, "sem_arquivos", "Escolha ao menos um arquivo.");
      return withServer(reply, request.params.serverId, async (call) => {
        if (files.some(({ name }) => join(dir, name) === PROPERTIES)) return managed(reply);
        for (const { name, data } of files) {
          await call(`/files/write?${query(join(dir, name))}`, {
            method: "POST",
            body: new Uint8Array(data),
            headers: { "content-type": "application/octet-stream" },
            timeoutMs: 120_000,
          });
        }
        const entries = files.map(({ name, data }) => ({
          name,
          path: join(dir, name),
          type: "file" as const,
          size: data.length,
          editable: data.length <= EDIT_LIMIT && textOf(data) !== null,
        }));
        return reply.code(201).send({ entries });
      });
    },
  );

  app.get(
    "/servers/:serverId/files/download",
    { schema: { params: Params, querystring: FilePath } },
    async (request, reply) => {
      const file = cleanPath(request.query.path);
      if (!file) return badPath(reply);
      return withServer(reply, request.params.serverId, async (call) => {
        const response = await call(`/files/contents?${query(file, { download: "1" })}`, {
          timeoutMs: 30 * 60_000,
        });
        const name = file.split("/").pop() ?? "arquivo";
        const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
        reply
          .type("application/octet-stream")
          .header(
            "content-disposition",
            `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
          );
        if (file === PROPERTIES) {
          // Baixar não pode mostrar o que o editor esconde.
          const text = Buffer.from(await response.arrayBuffer()).toString("utf8");
          const masked = Buffer.from(maskSecrets(text));
          return reply.header("content-length", masked.length).send(masked);
        }
        const length = response.headers.get("content-length");
        if (length) reply.header("content-length", length);
        return reply.send(response.body ? Readable.fromWeb(response.body as ReadableStream) : "");
      });
    },
  );
};
