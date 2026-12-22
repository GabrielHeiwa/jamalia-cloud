import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/sessions.js";
import { loadConfig } from "../src/config.js";
import { createDb, runMigrations } from "../src/db/client.js";
import { machines, servers, users } from "../src/db/schema.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Defina DATABASE_URL (use scripts/ci-local.sh)");

const setupToken = randomBytes(24).toString("hex");
const config = loadConfig({
  DATABASE_URL: databaseUrl,
  SETUP_TOKEN: setupToken,
  LOG_LEVEL: "silent",
  SECRET_KEY: randomBytes(32).toString("hex"),
});
const { db, pool } = createDb(databaseUrl);
const MiB = 1024 * 1024;
let app: FastifyInstance;
let cookies: Record<string, string>;
let serverId = "";
let wingsToken = "";

// Wings de mentira com a pasta do servidor na memória ("config/paper.yml" → conteúdo).
let disk = new Map<string, Buffer>();
let writes: string[] = [];
const wings = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    if (request.headers.authorization !== `Bearer ${wingsToken}`) return response.writeHead(403).end();
    const url = new URL(request.url ?? "", "http://wings");
    const prefix = `/api/servers/${serverId}/files/`;
    const action = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : "";
    const target = (url.searchParams.get("file") ?? url.searchParams.get("directory") ?? "").replace(
      /^\/+/,
      "",
    );
    const isDir = (path: string) => [...disk.keys()].some((key) => key.startsWith(path ? `${path}/` : ""));
    const json = (status: number, body: unknown) =>
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (action === "list-directory") {
      if (!isDir(target)) return json(404, { error: "not found" });
      const names = new Map<string, Buffer | null>();
      for (const [key, data] of disk) {
        const rest = target ? key.slice(target.length + 1) : key;
        if (target && !key.startsWith(`${target}/`)) continue;
        const [first = "", ...more] = rest.split("/");
        names.set(first, more.length ? null : data);
      }
      const stats = [...names].map(([name, data]) => ({
        name,
        modified: "2026-12-01T10:00:00Z",
        size: data?.length ?? 4096,
        directory: data === null,
        file: data !== null,
        symlink: false,
        mime:
          data === null
            ? "inode/directory"
            : name.endsWith(".jar")
              ? "application/zip"
              : "text/plain; charset=utf-8",
      }));
      return json(200, stats);
    }
    if (action === "contents") {
      const data = disk.get(target);
      if (!data)
        return isDir(target) ? json(400, { error: "is a directory" }) : json(404, { error: "not found" });
      return response.writeHead(200, { "content-length": data.length }).end(data);
    }
    if (action === "write" && request.method === "POST") {
      if (isDir(target)) return json(400, { error: "is a directory" });
      writes.push(target);
      disk.set(target, Buffer.concat(chunks));
      return response.writeHead(204).end();
    }
    json(404, { error: "not found" });
  });
});

const files = (query: string, extra: object = {}) => ({
  method: "GET" as const,
  url: `/api/v1/servers/${serverId}/files${query}`,
  cookies,
  ...extra,
});

/** Monta um multipart/form-data como o navegador manda. */
function multipart(parts: { field?: string; name: string; data: string | Buffer }[]) {
  const boundary = `----teste${randomBytes(8).toString("hex")}`;
  const chunks = parts.flatMap(({ field = "files", name, data }) => [
    Buffer.from(
      `--${boundary}\r\ncontent-disposition: form-data; name="${field}"; filename="${name}"\r\ncontent-type: application/octet-stream\r\n\r\n`,
    ),
    Buffer.from(data),
    Buffer.from("\r\n"),
  ]);
  return {
    payload: Buffer.concat([...chunks, Buffer.from(`--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

beforeAll(async () => {
  await runMigrations(db);
  await new Promise<void>((resolve) => wings.listen(0, "127.0.0.1", resolve));
});

beforeEach(async () => {
  await db.execute(sql`truncate table ${users}, ${machines} cascade`);
  disk = new Map([
    ["server.properties", Buffer.from("motd=Olá\nwhite-list=true\n")],
    ["config/paper.yml", Buffer.from("spawn: true\n")],
    ["plugins/mapa.jar", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00])],
    ["logs/grande.log", Buffer.alloc(2 * MiB + 1, "a")],
  ]);
  writes = [];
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
  await pool.end();
});

describe("arquivos do servidor", () => {
  it("lista pastas primeiro e marca o que abre no editor", async () => {
    const root = await app.inject(files("?path=/"));
    expect(root.statusCode).toBe(200);
    expect(root.json().path).toBe("/");
    expect(root.json().entries.map((entry: { path: string }) => entry.path)).toEqual([
      "config",
      "logs",
      "plugins",
      "server.properties",
    ]);
    expect(root.json().entries[3]).toEqual({
      name: "server.properties",
      path: "server.properties",
      type: "file",
      size: 26,
      modifiedAt: "2026-12-01T10:00:00Z",
      editable: true,
    });
    const pastas = async (path: string) => (await app.inject(files(`?path=${path}`))).json().entries;
    expect((await pastas("plugins"))[0]).toMatchObject({ path: "plugins/mapa.jar", editable: false });
    expect((await pastas("/logs/"))[0]).toMatchObject({ path: "logs/grande.log", editable: false });
    expect((await app.inject(files("?path=nada"))).statusCode).toBe(404);
  });

  it("lê texto e recusa arquivo grande, binário ou pasta", async () => {
    const read = (path: string) => app.inject(files(`/content?path=${encodeURIComponent(path)}`));
    const text = await read("server.properties");
    expect(text.statusCode).toBe(200);
    expect(text.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(text.body).toBe("motd=Olá\nwhite-list=true\n");
    expect((await read("logs/grande.log")).json().error).toBe("arquivo_grande");
    expect((await read("logs/grande.log")).statusCode).toBe(413);
    expect((await read("plugins/mapa.jar")).json()).toMatchObject({ error: "arquivo_binario" });
    expect((await read("config")).json().error).toBe("caminho_invalido");
    expect((await read("sumiu.txt")).statusCode).toBe(404);
  });

  it("salva texto e recusa acima de 2 MiB", async () => {
    const save = (body: string, path = "config/paper.yml") =>
      app.inject({
        method: "PUT",
        url: `/api/v1/servers/${serverId}/files/content?path=${path}`,
        cookies,
        headers: { "content-type": "text/plain;charset=utf-8" },
        payload: body,
      });
    expect((await save("spawn: false # ação\n")).statusCode).toBe(204);
    expect(disk.get("config/paper.yml")?.toString()).toBe("spawn: false # ação\n");
    expect((await save("nova=1\n", "config/novo.txt")).statusCode).toBe(204);
    const big = await save("a".repeat(2 * MiB + 1));
    expect(big.statusCode).toBe(413);
    expect(big.json().error).toBe("envio_grande");
    expect(writes).toEqual(["config/paper.yml", "config/novo.txt"]);
  });

  it("envia vários arquivos para uma pasta", async () => {
    const sent = await app.inject({
      method: "POST",
      url: `/api/v1/servers/${serverId}/files/upload?path=plugins`,
      cookies,
      ...multipart([
        { name: "novo.jar", data: Buffer.from([0x50, 0x4b, 0x00]) },
        { name: "leia-me.txt", data: "olá" },
      ]),
    });
    expect(sent.statusCode).toBe(201);
    expect(sent.json().entries).toEqual([
      { name: "novo.jar", path: "plugins/novo.jar", type: "file", size: 3, editable: false },
      { name: "leia-me.txt", path: "plugins/leia-me.txt", type: "file", size: 4, editable: true },
    ]);
    expect(disk.get("plugins/leia-me.txt")?.toString()).toBe("olá");
  });

  it("não grava nada se um nome for inválido", async () => {
    const sent = await app.inject({
      method: "POST",
      url: `/api/v1/servers/${serverId}/files/upload?path=/`,
      cookies,
      ...multipart([
        { name: "bom.txt", data: "a" },
        { name: "..", data: "b" },
      ]),
    });
    expect(sent.statusCode).toBe(400);
    expect(sent.json().error).toBe("nome_invalido");
    expect(writes).toEqual([]);
  });

  it("baixa o arquivo como anexo", async () => {
    const download = await app.inject(files("/download?path=plugins/mapa.jar"));
    expect(download.statusCode).toBe(200);
    expect(download.headers["content-type"]).toBe("application/octet-stream");
    expect(download.headers["content-disposition"]).toBe(
      "attachment; filename=\"mapa.jar\"; filename*=UTF-8''mapa.jar",
    );
    expect(download.rawPayload).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]));
  });

  it("recusa caminho com .., sem sessão, servidor desconhecido e máquina fora do ar", async () => {
    expect((await app.inject(files("?path=../../etc"))).json().error).toBe("caminho_invalido");
    expect((await app.inject(files("/content?path=config/../../x"))).statusCode).toBe(400);
    expect((await app.inject(files("/content?path=/"))).statusCode).toBe(400);
    expect((await app.inject(files("?path=/", { cookies: {} }))).statusCode).toBe(401);
    const other = await app.inject({ method: "GET", url: `/api/v1/servers/${randomUUID()}/files`, cookies });
    expect(other.json().error).toBe("nao_encontrado");
    await db.update(machines).set({ wingsPort: 1 });
    expect((await app.inject(files("?path=/"))).statusCode).toBe(502);
  });
});
