import { expect, test } from "vitest";
import { WebSocketServer } from "ws";
import { relayWingsConsole } from "../src/servers/console.js";

test("banco fora durante um aviso de estado do Wings não gera erro solto", async () => {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => wss.once("listening", resolve));
  const { port } = wss.address() as { port: number };
  wss.on("connection", (socket) => socket.send(JSON.stringify({ event: "status", args: ["running"] })));
  const soltos: unknown[] = [];
  const anota = (erro: unknown) => soltos.push(erro);
  process.on("unhandledRejection", anota);
  const relay = relayWingsConsole({
    url: `ws://127.0.0.1:${port}`,
    origin: "http://painel",
    token: () => "t",
    stateFor: async () => {
      throw new Error("banco fora");
    },
    send: () => {},
    onDown: () => {},
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  relay.close();
  wss.close();
  process.off("unhandledRejection", anota);
  expect(soltos).toEqual([]);
});
