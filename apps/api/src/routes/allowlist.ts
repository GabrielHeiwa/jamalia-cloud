import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { type Static, Type } from "@sinclair/typebox";
import type { FastifyReply } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { WingsRejected } from "../servers/wings.js";
import { requireUser } from "./auth.js";
import { apiError, ErrorBody } from "./errors.js";
import { type ServerCall, serverCalls } from "./server-calls.js";

const Params = Type.Object({ serverId: Type.String({ format: "uuid" }) });
const Player = Type.Object({ uuid: Type.String(), name: Type.String() });
type Player = Static<typeof Player>;
const Allowlist = Type.Object({ enabled: Type.Boolean(), players: Type.Array(Player) });
const Errors = {
  400: ErrorBody,
  401: ErrorBody,
  404: ErrorBody,
  409: ErrorBody,
  502: ErrorBody,
  503: ErrorBody,
};

/** O whitelist.json tem erro; a API não grava por cima para não tirar ninguém da lista. */
class BrokenList extends Error {}

async function readFile(call: ServerCall, file: string): Promise<string | null> {
  try {
    return await (await call(`/files/contents?${new URLSearchParams({ file })}`)).text();
  } catch (error) {
    if (error instanceof WingsRejected && error.status === 404) return null;
    throw error;
  }
}

const writeFile = (call: ServerCall, file: string, text: string) =>
  call(`/files/write?${new URLSearchParams({ file })}`, {
    method: "POST",
    body: text,
    headers: { "content-type": "application/octet-stream" },
  });

function parsePlayers(text: string | null): Player[] {
  if (text === null || text.trim() === "") return [];
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    throw new BrokenList();
  }
  if (!Array.isArray(list)) throw new BrokenList();
  return list
    .filter((item) => typeof item?.uuid === "string" && typeof item?.name === "string")
    .map(({ uuid, name }) => ({ uuid, name }));
}

/** `white-list` do server.properties. Sem o arquivo, vale o padrão do painel: ligada (E1-13). */
function isEnabled(properties: string | null) {
  const line = /^white-list\s*=\s*(\S*)/m.exec(properties ?? "");
  return line ? line[1] === "true" : properties === null;
}

function setProperty(text: string, key: string, value: string) {
  const line = new RegExp(`^${key}\\s*=.*$`, "m");
  if (line.test(text)) return text.replace(line, `${key}=${value}`);
  return `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${key}=${value}\n`;
}

/** Com o servidor ligado, a mudança vale na hora por comando no console. */
async function isLive(call: ServerCall) {
  const { state } = (await (await call("")).json()) as { state?: string };
  return state === "running" || state === "starting";
}

const sendCommand = (call: ServerCall, command: string) =>
  call("/commands", { method: "POST", json: { commands: [command] } });

/** Busca o UUID da conta original pelo nome. */
async function lookup(config: Config, name: string): Promise<Player | "nao_existe" | "fora_do_ar"> {
  let response: Response;
  try {
    response = await fetch(`${config.mojangApiUrl}/users/profiles/minecraft/${encodeURIComponent(name)}`, {
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return "fora_do_ar";
  }
  if (response.status === 404 || response.status === 204) return "nao_existe";
  if (!response.ok) return "fora_do_ar";
  const body = (await response.json().catch(() => null)) as { id?: unknown; name?: unknown } | null;
  if (typeof body?.id !== "string" || !/^[0-9a-f]{32}$/i.test(body.id) || typeof body.name !== "string") {
    return "fora_do_ar";
  }
  const id = body.id.toLowerCase();
  const uuid = `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
  return { uuid, name: body.name };
}

export const allowlistRoutes: FastifyPluginAsyncTypebox<{ db: Db; config: Config }> = async (
  app,
  { db, config },
) => {
  app.decorateRequest("user", null);
  app.addHook("onRequest", requireUser(db));
  const withServer = serverCalls(db, config);
  const withList = <T>(reply: FastifyReply, serverId: string, run: (call: ServerCall) => Promise<T>) =>
    withServer(reply, serverId, async (call) => {
      try {
        return await run(call);
      } catch (error) {
        if (!(error instanceof BrokenList)) throw error;
        return apiError(
          reply,
          409,
          "lista_invalida",
          "O whitelist.json do servidor tem um erro. Corrija pelo editor de arquivos.",
        );
      }
    });
  // Uma mudança por vez em cada servidor: cada uma lê, muda e grava o whitelist.json inteiro.
  // Sem a fila, duas mudanças juntas liam a mesma lista e a segunda apagava a primeira.
  const queues = new Map<string, Promise<unknown>>();
  const withChange = <T>(reply: FastifyReply, serverId: string, run: (call: ServerCall) => Promise<T>) => {
    const key = serverId.toLowerCase();
    const result = (queues.get(key) ?? Promise.resolve()).then(() => withList(reply, serverId, run));
    const tail = result.catch(() => {});
    queues.set(key, tail);
    void tail.then(() => {
      if (queues.get(key) === tail) queues.delete(key);
    });
    return result;
  };

  app.get(
    "/servers/:serverId/allowlist",
    { schema: { params: Params, response: { 200: Allowlist, ...Errors } } },
    async (request, reply) =>
      withList(reply, request.params.serverId, async (call) => {
        const [properties, list] = await Promise.all([
          readFile(call, "/server.properties"),
          readFile(call, "/whitelist.json"),
        ]);
        return { enabled: isEnabled(properties), players: parsePlayers(list) };
      }),
  );

  // Desligar deixa qualquer conta original entrar; a tela pede confirmação antes.
  app.patch(
    "/servers/:serverId/allowlist",
    {
      schema: {
        params: Params,
        body: Type.Object({ enabled: Type.Boolean() }, { additionalProperties: false }),
        response: { 200: Allowlist, ...Errors },
      },
    },
    async (request, reply) =>
      withChange(reply, request.params.serverId, async (call) => {
        const { enabled } = request.body;
        const players = parsePlayers(await readFile(call, "/whitelist.json"));
        if (await isLive(call)) {
          // O Paper grava a mudança no server.properties sozinho.
          await sendCommand(call, `whitelist ${enabled ? "on" : "off"}`);
        } else {
          const properties = (await readFile(call, "/server.properties")) ?? "";
          await writeFile(call, "/server.properties", setProperty(properties, "white-list", String(enabled)));
        }
        return { enabled, players };
      }),
  );

  app.post(
    "/servers/:serverId/allowlist/players",
    {
      schema: {
        params: Params,
        body: Type.Object(
          { name: Type.String({ pattern: "^[A-Za-z0-9_]{3,16}$" }) },
          { additionalProperties: false },
        ),
        response: { 201: Player, ...Errors },
      },
    },
    async (request, reply) =>
      withChange(reply, request.params.serverId, async (call) => {
        const found = await lookup(config, request.body.name);
        if (found === "nao_existe") {
          return apiError(
            reply,
            404,
            "jogador_nao_encontrado",
            "Não existe conta original do Minecraft com esse nome.",
          );
        }
        if (found === "fora_do_ar") {
          return apiError(
            reply,
            502,
            "mojang_indisponivel",
            "Não deu para consultar a conta na Mojang. Tente de novo.",
          );
        }
        const players = parsePlayers(await readFile(call, "/whitelist.json"));
        if (!players.some((player) => player.uuid === found.uuid)) {
          await writeFile(call, "/whitelist.json", `${JSON.stringify([...players, found], null, 2)}\n`);
          if (await isLive(call)) await sendCommand(call, "whitelist reload");
        }
        return reply.code(201).send(found);
      }),
  );

  app.delete(
    "/servers/:serverId/allowlist/players/:playerUuid",
    {
      schema: {
        params: Type.Object({
          serverId: Type.String({ format: "uuid" }),
          playerUuid: Type.String({ format: "uuid" }),
        }),
        response: { 204: Type.Null(), ...Errors },
      },
    },
    async (request, reply) =>
      withChange(reply, request.params.serverId, async (call) => {
        const uuid = request.params.playerUuid.toLowerCase();
        const players = parsePlayers(await readFile(call, "/whitelist.json"));
        const rest = players.filter((player) => player.uuid.toLowerCase() !== uuid);
        if (rest.length === players.length) {
          return apiError(reply, 404, "nao_encontrado", "Esse jogador não está na lista.");
        }
        await writeFile(call, "/whitelist.json", `${JSON.stringify(rest, null, 2)}\n`);
        // Com enforce-whitelist ligado, quem saiu da lista é desconectado no reload.
        if (await isLive(call)) await sendCommand(call, "whitelist reload");
        return reply.code(204).send(null);
      }),
  );
};
