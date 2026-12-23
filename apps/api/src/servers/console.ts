import { createHmac, randomUUID } from "node:crypto";
import WebSocket from "ws";

/** Quadros que o painel recebe (docs/api/openapi.yaml, Console*). */
export type ConsoleFrame =
  | { type: "log"; line: string; at: string }
  | { type: "state"; state: string }
  | { type: "stats"; cpuPercent: number; memoryMb: number }
  | { type: "error"; error: string; message: string };

// O que o painel pode fazer no Wings: abrir o console, mandar comandos, ver a instalação e os erros.
const PERMISSIONS = [
  "websocket.connect",
  "control.console",
  "admin.websocket.install",
  "admin.websocket.errors",
];

/**
 * Token do console do Wings: JWT HS256 assinado com o token da máquina, válido por 10 minutos.
 * O Wings avisa antes de vencer ("token expiring") e o painel manda outro.
 */
export function wingsConsoleToken(machineToken: string, serverId: string, userId: string, now = Date.now()) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const iat = Math.floor(now / 1000);
  const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    iat,
    exp: iat + 600,
    jti: randomUUID(),
    user_uuid: userId,
    server_uuid: serverId,
    permissions: PERMISSIONS,
    scope: "websocket",
  })}`;
  return `${body}.${createHmac("sha256", machineToken).update(body).digest("base64url")}`;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: tira os códigos de cor (ANSI) do console.
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b[@-_]|\r/g;
export const plainLine = (line: string) => line.replace(ANSI, "");

interface RelayOptions {
  /** Endereço WebSocket do console no Wings: ws://host:porta/api/servers/{id}/ws. */
  url: string;
  /** Endereço do painel que o Wings conhece (remote no config.yml); vai como Origin. */
  origin: string;
  /** Gera um token novo a cada autenticação. */
  token: () => string;
  /** Estado que o painel mostra para um estado do Wings (inclui awaiting_eula). */
  stateFor: (live: string) => Promise<string>;
  send: (frame: ConsoleFrame) => void;
  /** O Wings não respondeu ou fechou a conexão. */
  onDown: (reason: string) => void;
}

/** Conecta ao console do Wings e traduz as mensagens dele para os quadros do painel. */
export function relayWingsConsole(options: RelayOptions) {
  const upstream = new WebSocket(options.url, {
    origin: options.origin,
    handshakeTimeout: 10_000,
    maxPayload: 1024 * 1024,
  });
  let live = "";
  let closing = false;
  const toWings = (event: string, args: (string | null)[] = []) => {
    if (upstream.readyState === WebSocket.OPEN) upstream.send(JSON.stringify({ event, args }));
  };
  const down = (reason: string) => {
    if (closing) return;
    closing = true;
    upstream.terminate();
    options.onDown(reason);
  };

  upstream.on("open", () => toWings("auth", [options.token()]));
  upstream.on("error", () => down("o Wings não respondeu"));
  upstream.on("close", () => down("o Wings fechou o console"));
  upstream.on("message", async (data) => {
    let message: { event?: unknown; args?: unknown };
    try {
      message = JSON.parse(String(data));
    } catch {
      return;
    }
    const args = Array.isArray(message.args) ? message.args.map(String) : [];
    const at = new Date().toISOString();
    switch (message.event) {
      case "auth success":
        // Só na primeira vez: depois de renovar o token, o Wings não manda o estado de novo.
        if (!live) toWings("send logs");
        return;
      case "token expiring":
      case "token expired":
        toWings("auth", [options.token()]);
        return;
      case "console output":
      case "install output":
        for (const line of args) options.send({ type: "log", line: plainLine(line), at });
        return;
      case "install started":
        options.send({ type: "state", state: "installing" });
        return;
      case "status":
        live = args[0] ?? "";
        try {
          options.send({ type: "state", state: await options.stateFor(live) });
        } catch {
          // Banco fora do ar: avisa a tela e segue; um erro solto aqui derrubaria a API inteira.
          options.send({
            type: "error",
            error: "banco_indisponivel",
            message: "O banco de dados está fora do ar. O estado volta a aparecer quando ele voltar.",
          });
        }
        return;
      case "stats": {
        try {
          const stats = JSON.parse(args[0] ?? "{}") as { cpu_absolute?: number; memory_bytes?: number };
          options.send({
            type: "stats",
            cpuPercent: Math.round((stats.cpu_absolute ?? 0) * 10) / 10,
            memoryMb: Math.round((stats.memory_bytes ?? 0) / 1024 / 1024),
          });
        } catch {}
        return;
      }
      case "daemon error":
        options.send({ type: "error", error: "erro_na_maquina", message: args[0] ?? "Erro no Wings." });
        return;
      case "throttled":
        options.send({
          type: "error",
          error: "muitas_mensagens",
          message: "Espere um pouco e tente de novo.",
        });
        return;
      case "jwt error":
        down(`o Wings recusou o token: ${args[0] ?? ""}`);
        return;
    }
  });

  return {
    /** Último estado avisado pelo Wings. */
    get live() {
      return live;
    },
    command(command: string) {
      toWings("send command", [command]);
    },
    close() {
      closing = true;
      upstream.terminate();
    },
  };
}
