import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { machines, serverBackups, servers } from "../src/db/schema.js";
import { db, type Harness, prepare, start, stop, wings } from "./apoio-revisoes.js";

let h: Harness;
let machineId: string;
beforeAll(start);
afterAll(stop);
beforeEach(async () => {
  h = await prepare("motd=Mundo\n");
  wings.autoFinish = false;
  machineId = (await h.rows()).machine.id;
});

const setDir = (backupDir: unknown) =>
  h.app.inject({
    method: "PUT",
    url: `/api/v1/machines/${machineId}/backup-dir`,
    cookies: h.cookies,
    payload: { backupDir },
  });
const line = (yaml: string, name: string) => new RegExp(`^ *${name}: (.*)$`, "m").exec(yaml)?.[1];
const savedDir = async () => (await h.rows()).machine.backupDir;
const confirm = { confirm: "Sobrevivência" };

describe("pasta dos backups (E2-09)", () => {
  it("grava a pasta, devolve o config.yml novo com o mesmo token e mostra a pasta", async () => {
    const before = (
      await h.app.inject({ url: `/api/v1/machines/${machineId}/wings-config`, cookies: h.cookies })
    ).body;
    const saved = await setDir("/mnt/d/jamalia-backups/");
    expect(saved.statusCode).toBe(200);
    expect(saved.headers["cache-control"]).toBe("no-store");
    const { machine, wingsConfig } = saved.json();
    expect(machine).toMatchObject({
      id: machineId,
      dataDir: "/srv/wings",
      backupDir: "/mnt/d/jamalia-backups",
    });
    expect(line(wingsConfig, "backup_directory")).toBe('"/mnt/d/jamalia-backups"');
    expect(line(wingsConfig, "data")).toBe('"/srv/wings/volumes"');
    expect(line(wingsConfig, "token")).toBe(line(before, "token"));
    expect(wingsConfig.replace(/^ *backup_directory: .*$/m, "")).toBe(
      before.replace(/^ *backup_directory: .*$/m, ""),
    );

    const shown = await h.app.inject({ url: `/api/v1/machines/${machineId}`, cookies: h.cookies });
    expect(shown.json().backupDir).toBe("/mnt/d/jamalia-backups");
    const listed = await h.app.inject({ url: "/api/v1/machines", cookies: h.cookies });
    expect(listed.json().machines[0].backupDir).toBe("/mnt/d/jamalia-backups");
    expect((await h.api("GET", "/backups")).json().directory).toBe("/mnt/d/jamalia-backups");
    const again = await h.app.inject({
      url: `/api/v1/machines/${machineId}/wings-config`,
      cookies: h.cookies,
    });
    expect(line(again.body, "backup_directory")).toBe('"/mnt/d/jamalia-backups"');

    // null volta à pasta padrão.
    const back = await setDir(null);
    expect(back.statusCode).toBe(200);
    expect(back.json().machine.backupDir).toBeNull();
    expect(line(back.json().wingsConfig, "backup_directory")).toBe('"/srv/wings/backups"');
    expect((await h.api("GET", "/backups")).json().directory).toBe("/srv/wings/backups");
  });

  it("recusa pasta dentro da pasta do Wings ou que contém ela; a padrão fica null", async () => {
    for (const dir of [
      "/srv/wings",
      "/srv/wings/",
      "/srv/wings/volumes",
      "/srv/wings/backups/velhos",
      "/srv",
      "/",
    ]) {
      const refused = await setDir(dir);
      expect(refused.statusCode, dir).toBe(400);
      if (dir !== "/") expect(refused.json().error, dir).toBe("caminho_invalido");
    }
    for (const dir of ["srv/b", "/srv/../b", "/srv/.b", "/srv/b c", 7]) {
      expect((await setDir(dir)).statusCode, String(dir)).toBe(400);
    }
    expect(
      (
        await h.app.inject({
          method: "PUT",
          url: `/api/v1/machines/${machineId}/backup-dir`,
          cookies: h.cookies,
          payload: {},
        })
      ).statusCode,
    ).toBe(400);
    expect(await savedDir()).toBeNull();

    // Nome que só começa igual à pasta do Wings fica fora dela.
    expect((await setDir("/srv/wings-backups")).json().machine.backupDir).toBe("/srv/wings-backups");
    const standard = await setDir("/srv/wings/backups/");
    expect(standard.statusCode).toBe(200);
    expect(standard.json().machine.backupDir).toBeNull();
    expect(await savedDir()).toBeNull();
  });

  it("recusa com 409 enquanto um backup ou uma restauração da máquina não terminou", async () => {
    const { id } = (await h.api("POST", "/backups")).json();
    const busy = await setDir("/mnt/d/b");
    expect(busy.statusCode).toBe(409);
    expect(busy.json().error).toBe("backup_em_andamento");
    expect(await savedDir()).toBeNull();

    await h.remote("POST", `/backups/${id}`, { successful: true, checksum: "ab12", size: 10 });
    expect((await setDir("/mnt/d/b")).statusCode).toBe(200);

    expect((await h.api("POST", `/backups/${id}/restore`, confirm)).statusCode).toBe(202);
    expect((await setDir("/mnt/d/c")).statusCode).toBe(409);
    expect(await savedDir()).toBe("/mnt/d/b");
    await h.remote("POST", `/backups/${id}/restore`, { successful: true });
    expect((await setDir("/mnt/d/c")).statusCode).toBe(200);
  });

  it("um backup em andamento de outra máquina não trava esta", async () => {
    const other = await h.app.inject({
      method: "POST",
      url: "/api/v1/machines",
      cookies: h.cookies,
      payload: {
        name: "Outra",
        address: "203.0.113.11",
        wingsHost: "127.0.0.1",
        wingsPort: 8141,
        sftpPort: 2023,
        dataDir: "/srv/outra",
      },
    });
    const { server } = await h.rows();
    const { id: _id, createdAt: _at, ...copy } = server;
    const [moved] = await db
      .insert(servers)
      .values({ ...copy, name: "Da outra", port: 25602, machineId: other.json().machine.id })
      .returning();
    await db.insert(serverBackups).values({
      serverId: moved?.id ?? "",
      kind: "manual",
      minecraftVersion: "1.21.4",
      paperBuild: 232,
      jarSha256: "2".repeat(64),
    });
    expect((await setDir("/mnt/d/b")).statusCode).toBe(200);
  });

  it("o cadastro aceita a pasta dos backups com as mesmas regras", async () => {
    const register = (backupDir?: string) =>
      h.app.inject({
        method: "POST",
        url: "/api/v1/machines",
        cookies: h.cookies,
        payload: {
          name: `Nova ${backupDir ?? "padrão"}`,
          address: "203.0.113.12",
          wingsHost: "127.0.0.1",
          wingsPort: 8142,
          sftpPort: 2024,
          dataDir: "/srv/nova/",
          ...(backupDir === undefined ? {} : { backupDir }),
        },
      });
    const chosen = await register("/mnt/d/nova/");
    expect(chosen.statusCode).toBe(201);
    expect(chosen.json().machine.backupDir).toBe("/mnt/d/nova");
    expect(line(chosen.json().wingsConfig, "backup_directory")).toBe('"/mnt/d/nova"');
    const plain = await register();
    expect(plain.json().machine.backupDir).toBeNull();
    expect(line(plain.json().wingsConfig, "backup_directory")).toBe('"/srv/nova/backups"');

    const inside = await register("/srv/nova/volumes");
    expect(inside.statusCode).toBe(400);
    expect(inside.json().error).toBe("caminho_invalido");
    const names = (await db.select({ name: machines.name }).from(machines)).map((row) => row.name);
    expect(names.sort()).toEqual(["Máquina principal", "Nova /mnt/d/nova/", "Nova padrão"]);
  });

  it("sem login recusa com 401 e máquina que não existe dá 404", async () => {
    const anonymous = await h.app.inject({
      method: "PUT",
      url: `/api/v1/machines/${machineId}/backup-dir`,
      payload: { backupDir: "/mnt/d/b" },
    });
    expect(anonymous.statusCode).toBe(401);
    machineId = "00000000-0000-4000-8000-000000000000";
    expect((await setDir("/mnt/d/b")).statusCode).toBe(404);
    expect(
      (await db.select({ dir: machines.backupDir }).from(machines).where(eq(machines.backupDir, "/mnt/d/b")))
        .length,
    ).toBe(0);
  });

  it("o Compose do Wings monta a pasta dos backups com o mesmo caminho dentro e fora", () => {
    const raiz = new URL("../../../", import.meta.url);
    const compose = readFileSync(new URL("docker-compose.wings.yml", raiz), "utf8");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: é o texto do Compose, não um template.
    const dir = "${JAMALIA_BACKUP_DIR:-${JAMALIA_WINGS_DIR}/backups}";
    expect(compose).toContain(
      `source: ${dir}\n        target: ${dir}\n        bind: { create_host_path: false }`,
    );
    expect(readFileSync(new URL(".env.example", raiz), "utf8")).toMatch(/^JAMALIA_BACKUP_DIR=$/m);
  });
});
