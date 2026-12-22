import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import type { servers } from "../src/db/schema.js";
import { wingsServerConfig } from "../src/servers/wings.js";

const base = { DATABASE_URL: "postgres://x/y", SETUP_TOKEN: "t".repeat(24) };
const server = {
  id: randomUUID(),
  name: "Teste",
  port: 25601,
  memoryMb: 2048,
  image: "img",
  eulaAcceptedAt: null,
} as unknown as typeof servers.$inferSelect;

describe("limites dos containers de jogo", () => {
  it("por padrão não limita CPU nem disco: o servidor usa o que a máquina tiver", () => {
    const { build } = wingsServerConfig(server, loadConfig(base)).settings;
    expect(build).toMatchObject({ memory_limit: 2048, cpu_limit: 0, disk_space: 0 });
    const vazio = loadConfig({ ...base, GAME_CPU_PERCENT: "", GAME_DISK_MB: " " });
    expect(wingsServerConfig(server, vazio).settings.build).toMatchObject({ cpu_limit: 0, disk_space: 0 });
  });

  it("o .env.example e o docker-compose.yml também nascem sem limite", () => {
    const raiz = new URL("../../../", import.meta.url);
    const exemplo = readFileSync(new URL(".env.example", raiz), "utf8");
    expect(exemplo).toMatch(/^JAMALIA_GAME_CPU_PERCENT=0$/m);
    expect(exemplo).toMatch(/^JAMALIA_GAME_DISK_MB=0$/m);
    const compose = readFileSync(new URL("docker-compose.yml", raiz), "utf8");
    expect(compose).toMatch(/GAME_CPU_PERCENT: \$\{JAMALIA_GAME_CPU_PERCENT:-0\}$/m);
    expect(compose).toMatch(/GAME_DISK_MB: \$\{JAMALIA_GAME_DISK_MB:-0\}$/m);
  });

  it("usa os limites do .env, para quem quiser pôr um, e 0 desliga cada um", () => {
    const config = loadConfig({ ...base, GAME_CPU_PERCENT: "150", GAME_DISK_MB: "0" });
    expect(wingsServerConfig(server, config).settings.build).toMatchObject({ cpu_limit: 150, disk_space: 0 });
    const teto = loadConfig({ ...base, GAME_CPU_PERCENT: "200", GAME_DISK_MB: "20480" });
    expect(wingsServerConfig(server, teto).settings.build).toMatchObject({
      cpu_limit: 200,
      disk_space: 20480,
    });
    expect(() => loadConfig({ ...base, GAME_CPU_PERCENT: "-1" })).toThrow(/GAME_CPU_PERCENT/);
    expect(() => loadConfig({ ...base, GAME_DISK_MB: "1.5" })).toThrow(/GAME_DISK_MB/);
  });
});
