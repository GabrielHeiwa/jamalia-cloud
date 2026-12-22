import { randomUUID } from "node:crypto";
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
  it("manda ao Wings 2 núcleos e 20 GiB de disco por padrão", () => {
    const { build } = wingsServerConfig(server, loadConfig(base)).settings;
    expect(build).toMatchObject({ memory_limit: 2048, cpu_limit: 200, disk_space: 20480 });
  });

  it("usa os limites do .env, e 0 desliga cada um", () => {
    const config = loadConfig({ ...base, GAME_CPU_PERCENT: "150", GAME_DISK_MB: "0" });
    expect(wingsServerConfig(server, config).settings.build).toMatchObject({ cpu_limit: 150, disk_space: 0 });
    expect(() => loadConfig({ ...base, GAME_CPU_PERCENT: "-1" })).toThrow(/GAME_CPU_PERCENT/);
    expect(() => loadConfig({ ...base, GAME_DISK_MB: "1.5" })).toThrow(/GAME_DISK_MB/);
  });
});
