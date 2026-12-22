import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/sessions.js";
import { type Config, loadConfig } from "../src/config.js";
import { createDb, runMigrations } from "../src/db/client.js";
import { machines, servers, users } from "../src/db/schema.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Defina DATABASE_URL (use scripts/ci-local.sh)");

const setupToken = randomBytes(24).toString("hex");
const { db, pool } = createDb(databaseUrl);
const steve = { uuid: "8667ba71-b85a-4004-af54-457a9734eed7", name: "Steve" };
let config: Config;
let app: FastifyInstance;
let cookies: Record<string, string>;
let serverId = "";
let wingsToken = "";

// Wings de mentira: arquivos na memória, estado do servidor e comandos recebidos.
let disk = new Map<string, string>();
let live = "offline";
let commands: string[] = [];
const wings = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => {
    body += chunk;
  });
  request.on("end", () => {
    if (request.headers.authorization !== `Bearer ${wingsToken}`) return response.writeHead(403).end();
    const url = new URL(request.url ?? "", "http://wings");
    const file = url.searchParams.get("file") ?? "";
    const json = (status: number, data: unknown) =>
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
    if (url.pathname === `/api/servers/${serverId}`) return json(200, { state: live });
    if (url.pathname.endsWith("/files/contents")) {
      const text = disk.get(file);
      return text === undefined ? json(404, {}) : response.writeHead(200).end(text);
    }
    if (url.pathname.endsWith("/files/write")) {
      disk.set(file, body);
      return response.writeHead(204).end();
    }
    if (url.pathname.endsWith("/commands")) {
      commands.push(...JSON.parse(body).commands);
      return response.writeHead(204).end();
    }
    json(404, {});
  });
});

// Mojang de mentira: só a conta "Steve" existe; "Caiu" simula a Mojang fora do ar.
const mojang: Server = createServer((request, response) => {
  if (request.url === "/users/profiles/minecraft/steve") {
    return response
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ id: steve.uuid.replaceAll("-", ""), name: "Steve" }));
  }
  response.writeHead(request.url?.endsWith("/Caiu") ? 503 : 404).end();
});

const listen = async (server: Server) => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
};
const route = (path = "") => `/api/v1/servers/${serverId}/allowlist${path}`;
const add = (name: string) =>
  app.inject({ method: "POST", url: route("/players"), cookies, payload: { name } });

beforeAll(async () => {
  await runMigrations(db);
  await listen(wings);
  config = loadConfig({
    DATABASE_URL: databaseUrl,
    SETUP_TOKEN: setupToken,
    LOG_LEVEL: "silent",
    SECRET_KEY: randomBytes(32).toString("hex"),
    MOJANG_API_URL: `http://127.0.0.1:${await listen(mojang)}/`,
  });
});

beforeEach(async () => {
  await db.execute(sql`truncate table ${users}, ${machines} cascade`);
  disk = new Map([
    ["/server.properties", "motd=Teste\nwhite-list=true\nenforce-whitelist=true\n"],
    ["/whitelist.json", "[]\n"],
  ]);
  live = "offline";
  commands = [];
  app = await buildApp({ config, db });
  const setup = await app.inject({
    method: "POST",
    url: "/api/v1/auth/setup",
    payload: { setupToken, username: "demo", password: randomBytes(24).toString("hex") },
  });
  cookies = { [SESSION_COOKIE]: setup.cookies.find((c) => c.name === SESSION_COOKIE)?.value ?? "" };
  const registered = await app.inject({
    method: "POST",
    url: "/api/v1/machines",
    cookies,
    payload: {
      name: "Máquina principal",
      address: "203.0.113.10",
      wingsHost: "127.0.0.1",
      wingsPort: (wings.address() as AddressInfo).port,
      sftpPort: 2022,
      dataDir: "/srv/wings",
    },
  });
  const { machine, wingsConfig } = registered.json();
  wingsToken = JSON.parse(/^token: (".*")$/m.exec(wingsConfig)?.[1] ?? '""');
  const [row] = await db
    .insert(servers)
    .values({
      machineId: machine.id,
      name: "Sobrevivência",
      minecraftVersion: "1.21.4",
      paperBuild: 232,
      jarUrl: "https://fill-data.papermc.io/v1/objects/x/paper.jar",
      jarSha256: "ab".repeat(32),
      image: `ghcr.io/pelican-eggs/yolks:java_21@sha256:${"cd".repeat(32)}`,
      memoryMb: 2048,
      port: 25601,
      state: "offline",
      eulaAcceptedAt: new Date(),
    })
    .returning();
  serverId = row?.id ?? "";
});

afterEach(async () => {
  await app.close();
});

afterAll(async () => {
  await new Promise((resolve) => wings.close(resolve));
  await new Promise((resolve) => mojang.close(resolve));
  await pool.end();
});

describe("jogadores permitidos", () => {
  it("nasce ligada e vazia", async () => {
    const list = await app.inject({ method: "GET", url: route(), cookies });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual({ enabled: true, players: [] });
    disk.delete("/server.properties");
    disk.delete("/whitelist.json");
    expect((await app.inject({ method: "GET", url: route(), cookies })).json()).toEqual({
      enabled: true,
      players: [],
    });
  });

  it("adiciona pelo nome da conta original e remove pelo UUID", async () => {
    const added = await add("steve");
    expect(added.statusCode).toBe(201);
    expect(added.json()).toEqual(steve);
    expect(JSON.parse(disk.get("/whitelist.json") ?? "")).toEqual([steve]);
    expect((await add("steve")).statusCode).toBe(201);
    expect(JSON.parse(disk.get("/whitelist.json") ?? "")).toEqual([steve]);
    expect(commands).toEqual([]);

    const removed = await app.inject({ method: "DELETE", url: route(`/players/${steve.uuid}`), cookies });
    expect(removed.statusCode).toBe(204);
    expect(JSON.parse(disk.get("/whitelist.json") ?? "")).toEqual([]);
    const again = await app.inject({ method: "DELETE", url: route(`/players/${steve.uuid}`), cookies });
    expect(again.statusCode).toBe(404);
  });

  it("com o servidor ligado, vale na hora pelo console", async () => {
    live = "running";
    await add("steve");
    await app.inject({ method: "DELETE", url: route(`/players/${steve.uuid}`), cookies });
    await app.inject({ method: "PATCH", url: route(), cookies, payload: { enabled: false } });
    expect(commands).toEqual(["whitelist reload", "whitelist reload", "whitelist off"]);
    expect(disk.get("/server.properties")).toContain("white-list=true");
  });

  it("liga e desliga no server.properties com o servidor desligado", async () => {
    const off = await app.inject({ method: "PATCH", url: route(), cookies, payload: { enabled: false } });
    expect(off.json()).toEqual({ enabled: false, players: [] });
    expect(disk.get("/server.properties")).toBe("motd=Teste\nwhite-list=false\nenforce-whitelist=true\n");
    disk.set("/server.properties", "motd=Teste");
    await app.inject({ method: "PATCH", url: route(), cookies, payload: { enabled: true } });
    expect(disk.get("/server.properties")).toBe("motd=Teste\nwhite-list=true\n");
    expect(commands).toEqual([]);
  });

  it("recusa conta inexistente, nome inválido, Mojang fora do ar e lista com erro", async () => {
    expect((await add("Ninguem_123")).json().error).toBe("jogador_nao_encontrado");
    expect((await add("a b")).statusCode).toBe(400);
    expect((await add("Caiu")).json().error).toBe("mojang_indisponivel");
    disk.set("/whitelist.json", "[{");
    const broken = await add("steve");
    expect(broken.statusCode).toBe(409);
    expect(broken.json().error).toBe("lista_invalida");
    expect(disk.get("/whitelist.json")).toBe("[{");
  });
});
