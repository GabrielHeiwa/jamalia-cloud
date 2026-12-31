import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { servers } from "../src/db/schema.js";
import { mergeProperties, parseProperties } from "../src/revisions/properties.js";
import { db, type Harness, prepare, start, stop } from "./apoio-revisoes.js";

describe("mergeProperties", () => {
  it("troca só as linhas pedidas e mantém o resto", () => {
    const text = "#comentario\r\na=1\r\nb=2\r\nb=3\r\nserver-port=1\r\n\r\n";
    expect(mergeProperties(text, { b: "novo\\valor", c: " espaço" }, ["a"])).toBe(
      "#comentario\nb=novo\\\\valor\nserver-port=1\nc=\\ espaço\n",
    );
    expect(mergeProperties("", {}, [])).toBe("");
  });

  it("senha em várias linhas sai inteira, sem sobrar pedaço como chave", () => {
    const text = "rcon.password=parte\\\n    MARCA-FINAL\nmotd=a\n";
    const trocado = mergeProperties(text, { "rcon.password": "novo" }, []);
    expect(trocado).toBe("rcon.password=novo\nmotd=a\n");
    expect(mergeProperties(text, {}, ["rcon.password"])).toBe("motd=a\n");
    expect(Object.keys(parseProperties(trocado))).toEqual(["rcon.password", "motd"]);
  });

  it("lê como o Java: arquivo só com \\r e valor que começa com tab", () => {
    expect(mergeProperties("a=1\rmotd=velho\r", { motd: "novo" }, [])).toBe("a=1\nmotd=novo\n");
    const tab = mergeProperties("", { motd: "\tcom tab" }, []);
    expect(parseProperties(tab)).toEqual({ motd: "\tcom tab" });
  });
});

describe("limites que o Wings recebe", () => {
  let h: Harness;
  beforeAll(start);
  afterEach(async () => {
    await h.app.close();
  });
  afterAll(stop);

  it("CPU e disco do servidor valem; sem eles, o padrão da instalação", async () => {
    h = await prepare();
    const build = async () => (await h.remote("GET", `/servers/${h.serverId}`)).json().settings.build;
    expect(await build()).toMatchObject({
      cpu_limit: h.config.gameCpuPercent,
      disk_space: h.config.gameDiskMb,
    });
    await db.update(servers).set({ cpuPercent: 150, diskMb: 5000 }).where(eq(servers.id, h.serverId));
    expect(await build()).toMatchObject({ cpu_limit: 150, disk_space: 5000 });
  });
});
