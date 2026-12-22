import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/sessions.js";
import { loadConfig } from "../src/config.js";
import { createDb, runMigrations } from "../src/db/client.js";
import { machines, users } from "../src/db/schema.js";
import { isLanHost } from "../src/machines/lan-host.js";
import { checkAllMachines, wingsUrl } from "../src/machines/monitor.js";
import { encryptSecret } from "../src/machines/secret-box.js";
import { panelUrlForWings } from "../src/machines/wings-config.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Defina DATABASE_URL (use scripts/ci-local.sh)");

const setupToken = randomBytes(24).toString("hex");
const env = {
  DATABASE_URL: databaseUrl,
  SETUP_TOKEN: setupToken,
  LOG_LEVEL: "silent",
  SECRET_KEY: randomBytes(32).toString("hex"),
};
const panelUrl = "https://192.168.0.10:8443";
const config = loadConfig({ ...env, PANEL_PUBLIC_URL: panelUrl });
const key = config.secretKey as Buffer;
const { db, pool } = createDb(databaseUrl);
let app: FastifyInstance;
let cookies: Record<string, string>;

const remoteMachine = {
  name: "Máquina da sala",
  address: "192.168.0.50",
  wingsHost: "192.168.0.50",
  wingsPort: 8140,
  sftpPort: 2022,
  dataDir: "/srv/jamalia-wings",
};
const register = (body: object = {}) =>
  app.inject({ method: "POST", url: "/api/v1/machines", cookies, payload: { ...remoteMachine, ...body } });

async function start(appConfig = config) {
  app = await buildApp({ config: appConfig, db });
  const setup = await app.inject({
    method: "POST",
    url: "/api/v1/auth/setup",
    payload: { setupToken, username: "demo", password: randomBytes(24).toString("hex") },
  });
  const cookie = setup.cookies.find((c) => c.name === SESSION_COOKIE);
  cookies = cookie ? { [SESSION_COOKIE]: cookie.value } : {};
}

beforeAll(async () => {
  await runMigrations(db);
});

beforeEach(async () => {
  await db.execute(sql`truncate table ${users}, ${machines} cascade`);
});

afterEach(async () => {
  await app?.close();
});

afterAll(async () => {
  await pool.end();
});

describe("cadastro do Wings de outra máquina", () => {
  it("sem o painel em HTTPS, recusa o Wings de outro endereço", async () => {
    await start(loadConfig(env));
    const response = await register();
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("https_desligado");
  });

  it("com HTTPS, aceita IP da rede local e o config.yml aponta para o painel em HTTPS", async () => {
    await start();
    const response = await register();
    expect(response.statusCode).toBe(201);
    const { machine, wingsConfig } = response.json();
    expect(wingsConfig).toContain(`remote: "${panelUrl}"`);
    expect(wingsConfig).toContain("    enabled: true");
    expect(wingsConfig).toContain('    cert: "/srv/jamalia-wings/tls/wings.crt"');
    expect(wingsConfig).toContain('    key: "/srv/jamalia-wings/tls/wings.key"');
    expect(wingsConfig).not.toContain("http://");

    const again = await app.inject({ url: `/api/v1/machines/${machine.id}/wings-config`, cookies });
    expect(again.body).toBe(wingsConfig);

    // O Wings local continua como antes: HTTP pela rede interna e o endereço interno do painel.
    const local = (await register({ name: "Local", wingsHost: config.wingsHost, sftpPort: 2023 })).json();
    expect(local.wingsConfig).toContain(`remote: "${config.wingsPanelUrl}"`);
    expect(local.wingsConfig).toContain("    enabled: false");
  });

  it("recusa endereço fora da rede local, com ou sem HTTPS", async () => {
    await start();
    const blocked = [
      "8.8.8.8",
      "203.0.113.10",
      "127.0.0.2",
      "0.0.0.0",
      "169.254.169.254",
      "100.64.0.1",
      "224.0.0.1",
      "255.255.255.255",
      "172.32.0.1",
      "::1",
      "fd00::1",
      "localhost",
      "outro-container",
      "010.0.0.1",
    ];
    for (const [i, wingsHost] of blocked.entries()) {
      const response = await register({ name: `Bloqueada ${i}`, wingsHost });
      expect(response.statusCode, wingsHost).toBe(400);
      expect(response.json().error, wingsHost).toBe("endereco_nao_permitido");
    }
    expect((await app.inject({ url: "/api/v1/machines", cookies })).json().machines).toEqual([]);
  });

  it("aceita nome da rede só quando todos os endereços dele são da rede local", async () => {
    const dns =
      (...addresses: string[]) =>
      async () =>
        addresses.map((address) => ({ address, family: 4 }));
    expect(await isLanHost("pc-sala.lan", dns("192.168.0.50"))).toBe(true);
    expect(await isLanHost("pc-sala.lan", dns("192.168.0.50", "8.8.8.8"))).toBe(false);
    expect(await isLanHost("pc-sala.lan", dns("127.0.0.1"))).toBe(false);
    expect(await isLanHost("pc-sala.lan", dns())).toBe(false);
    expect(
      await isLanHost("pc-sala.lan", async () => {
        throw new Error("sem DNS");
      }),
    ).toBe(false);
    expect(await isLanHost("pc-sala", dns("192.168.0.50"))).toBe(false);
  });

  it("PANEL_PUBLIC_URL só vale com HTTPS", () => {
    expect(() => loadConfig({ ...env, PANEL_PUBLIC_URL: "http://192.168.0.10:8120" })).toThrow(/HTTPS/);
    expect(() => loadConfig({ ...env, PANEL_PUBLIC_URL: "https://192.168.0.10:8443/painel" })).toThrow(
      /HTTPS/,
    );
    expect(loadConfig({ ...env, PANEL_PUBLIC_URL: `${panelUrl}/` }).panelPublicUrl).toBe(panelUrl);
    // O painel aberto pelo endereço HTTPS também abre o console.
    expect(config.panelOrigins).toContain(panelUrl);
  });

  it("o painel fala com o Wings de outra máquina só por HTTPS e se apresenta com o endereço HTTPS", () => {
    expect(wingsUrl({ wingsHost: "192.168.0.50", wingsPort: 8140 }, "/api/system")).toBe(
      "https://192.168.0.50:8140/api/system",
    );
    expect(wingsUrl({ wingsHost: "jamalia-wings", wingsPort: 8140 }, "/api/system")).toBe(
      "http://jamalia-wings:8140/api/system",
    );
    expect(panelUrlForWings({ wingsHost: "192.168.0.50" }, config)).toBe(panelUrl);
    expect(panelUrlForWings({ wingsHost: "jamalia-wings" }, config)).toBe(config.wingsPanelUrl);
  });
});

describe("Wings de outra máquina em HTTPS", () => {
  let dir: string;
  let wings: Server;
  let received: string[];
  const certs = (name: string) => readFileSync(join(dir, name));

  beforeAll(() => {
    // CA e certificado de teste, só nesta pasta temporária, apagada no fim.
    dir = mkdtempSync(join(tmpdir(), "jamalia-tls-"));
    const openssl = (args: string) => execFileSync("openssl", args.split(" "), { cwd: dir, stdio: "ignore" });
    const ec = "-newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes";
    for (const ca of ["ca", "outra-ca"]) {
      openssl(`req -x509 ${ec} -keyout ${ca}.key -out ${ca}.crt -days 1 -subj /CN=${ca}`);
    }
    writeFileSync(join(dir, "ext"), "subjectAltName=IP:::1\nbasicConstraints=CA:FALSE\n");
    for (const [leaf, ca] of [
      ["wings", "ca"],
      ["falso", "outra-ca"],
    ] as const) {
      openssl(`req ${ec} -keyout ${leaf}.key -out ${leaf}.csr -subj /CN=${leaf}`);
      openssl(
        `x509 -req -in ${leaf}.csr -CA ${ca}.crt -CAkey ${ca}.key -days 1 -extfile ext -out ${leaf}.crt`,
      );
    }
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function serve(leaf: string, token: string) {
    received = [];
    wings = createServer({ key: certs(`${leaf}.key`), cert: certs(`${leaf}.crt`) }, (request, response) => {
      received.push(request.headers.authorization ?? "");
      if (request.headers.authorization !== `Bearer ${token}`) return void response.writeHead(403).end();
      const body = request.url === "/api/system" ? { version: "1.0.0" } : { memory_total: 1024 ** 3 };
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => wings.listen(0, "::1", resolve));
    const tokenId = randomBytes(8).toString("hex");
    const [row] = await db
      .insert(machines)
      .values({
        ...remoteMachine,
        wingsHost: "::1",
        wingsPort: (wings.address() as AddressInfo).port,
        tokenId,
        tokenEncrypted: encryptSecret(key, token, tokenId),
      })
      .returning();
    return row?.id ?? "";
  }

  afterEach(async () => {
    await new Promise((resolve) => wings.close(resolve));
  });

  const lastSeen = async (id: string) =>
    (await db.select().from(machines).where(eq(machines.id, id)))[0]?.lastSeenAt ?? null;

  it("fica online com o certificado assinado pela CA da instalação", async () => {
    await start();
    setDefaultCACertificates([...getCACertificates("default"), certs("ca.crt").toString()]);
    const id = await serve("wings", "segredo");
    await checkAllMachines(db, key);
    expect(await lastSeen(id)).not.toBeNull();
  });

  it("não fala com um Wings de certificado desconhecido e não entrega o token", async () => {
    await start();
    setDefaultCACertificates([...getCACertificates("default"), certs("ca.crt").toString()]);
    const id = await serve("falso", "segredo");
    await checkAllMachines(db, key);
    expect(await lastSeen(id)).toBeNull();
    expect(received).toEqual([]);
  });
});
