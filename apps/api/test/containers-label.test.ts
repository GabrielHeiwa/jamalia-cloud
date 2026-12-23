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

describe("label da instalação nos containers de jogo", () => {
  it("leva o prefixo da instalação configurada, não um nome fixo", () => {
    const labels = wingsServerConfig(server, loadConfig({ ...base, INSTANCE: "outra" })).settings.labels;
    expect(labels).toEqual({
      "io.jamalia.managed": "true",
      "io.jamalia.instance": "outra",
      "io.jamalia.server": server.id,
    });
  });

  it("aceita só prefixo com letras minúsculas, números e hífen", () => {
    expect(loadConfig(base).instance).toBe("jamalia");
    expect(loadConfig({ ...base, INSTANCE: "amigos-2" }).instance).toBe("amigos-2");
    expect(() => loadConfig({ ...base, INSTANCE: "Amigos" })).toThrow(/INSTANCE/);
    expect(() => loadConfig({ ...base, INSTANCE: "-x" })).toThrow(/INSTANCE/);
  });
});
