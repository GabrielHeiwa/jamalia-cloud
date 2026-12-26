import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { maskSecrets } from "../src/revisions/properties.js";
import { type Harness, prepare, start, stop, wings } from "./apoio-revisoes.js";

const PROPERTIES = "#Minecraft server properties\nmotd=Oi\nrcon.password=segredo-do-rcon\nenable-rcon=true\n";
const MESSAGE = "Edite pelas Configurações do servidor.";

let h: Harness;
const files = (path = "", method: "GET" | "PUT" = "GET", payload?: string) =>
  h.app.inject({
    method,
    url: `/api/v1/servers/${h.serverId}/files${path}`,
    cookies: h.cookies,
    ...(payload === undefined ? {} : { payload, headers: { "content-type": "text/plain" } }),
  });
const upload = (dir: string, names: string[]) => {
  const boundary = "limite";
  const parts = names.map(
    (name) =>
      `--${boundary}\r\ncontent-disposition: form-data; name="files"; filename="${name}"\r\n` +
      `content-type: application/octet-stream\r\n\r\nmotd=Trocado\r\n`,
  );
  return h.app.inject({
    method: "POST",
    url: `/api/v1/servers/${h.serverId}/files/upload?path=${encodeURIComponent(dir)}`,
    cookies: h.cookies,
    payload: `${parts.join("")}--${boundary}--\r\n`,
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  });
};

beforeAll(start);
afterEach(async () => {
  await h.app.close();
});
afterAll(stop);

describe("server.properties no editor de arquivos", () => {
  it("a lista avisa que o arquivo da raiz se edita pelas configurações", async () => {
    h = await prepare(PROPERTIES);
    wings.disk.set("config/server.properties", "motd=Outro\n");
    const root = (await files("?path=/")).json();
    expect(root.entries.map((entry: { path: string }) => entry.path)).toEqual(["server.properties"]);
    expect(root.managed).toEqual([{ path: "/server.properties", editIn: "settings", message: MESSAGE }]);
    expect((await files("?path=config")).json().managed).toEqual([]);
    wings.disk.delete("server.properties");
    expect((await files("?path=/")).json().managed).toEqual([]);
  });

  it("abre com as senhas escondidas", async () => {
    h = await prepare(PROPERTIES);
    const read = await files("/content?path=/server.properties");
    expect(read.statusCode).toBe(200);
    expect(read.body).toBe(
      "#Minecraft server properties\nmotd=Oi\nrcon.password=********\nenable-rcon=true\n",
    );
    // Outro arquivo com o mesmo nome, fora da raiz, abre como está.
    wings.disk.set("config/server.properties", "rcon.password=fica\n");
    expect((await files("/content?path=config/server.properties")).body).toBe("rcon.password=fica\n");
  });

  it("não salva nem recebe o arquivo da raiz, por qualquer caminho", async () => {
    h = await prepare(PROPERTIES);
    for (const path of [
      "server.properties",
      "/server.properties",
      "./server.properties",
      "//server.properties",
    ]) {
      const saved = await files(`/content?path=${encodeURIComponent(path)}`, "PUT", "motd=Trocado\n");
      expect(saved.statusCode).toBe(409);
      expect(saved.json()).toEqual({ error: "arquivo_gerenciado", message: MESSAGE });
    }
    const sent = await upload("/", ["mapa.txt", "server.properties"]);
    expect([sent.statusCode, sent.json().error]).toEqual([409, "arquivo_gerenciado"]);
    // Nada foi gravado, nem o outro arquivo do mesmo envio.
    expect(wings.calls.filter((call) => call.startsWith("POST /files/write"))).toEqual([]);
    expect(wings.disk.get("server.properties")).toBe(PROPERTIES);
    // Em outra pasta, o nome não é especial.
    expect((await files("/content?path=config/server.properties", "PUT", "a=b\n")).statusCode).toBe(204);
    expect((await upload("config", ["server.properties"])).statusCode).toBe(201);
  });
});

describe("esconder senhas do server.properties", () => {
  it("troca só o valor das senhas e mantém o resto do arquivo", () => {
    expect(maskSecrets("a=1\r\nrcon.password=x\r\nmanagement-server-secret: y\r\n#token=z\n")).toBe(
      "a=1\r\nrcon.password=********\r\nmanagement-server-secret=********\r\n#token=z\n",
    );
  });

  it("esconde também a continuação de uma senha em várias linhas", () => {
    expect(maskSecrets("rcon.password=parte\\\n  dois\\\n  tres\nmotd=a\\\\\nfim=1\n")).toBe(
      "rcon.password=********\nmotd=a\\\\\nfim=1\n",
    );
  });
});
