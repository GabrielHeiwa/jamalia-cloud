import { api, type ServerState, SIMULADO } from "@/lib/api";

type Frame =
  | { type: "log"; line: string; at: string }
  | { type: "state"; state: ServerState }
  | { type: "stats"; cpuPercent: number; memoryMb: number; players?: number }
  | { type: "error"; message: string; error: string };

type Eventos = {
  receber: (frame: Frame) => void;
  status: (message: string) => void;
  entrar: () => void;
};

function simular(id: string, { receber, status }: Eventos) {
  let ativo = true;
  let ultimo: ServerState | undefined;
  let tick = 0;
  const log = (line: string) => receber({ type: "log", line, at: new Date().toISOString() });
  async function atualizar() {
    const server = await api.getServer(id).catch(() => null);
    if (!ativo) return;
    if (!server) {
      status("Servidor indisponível.");
      return;
    }
    if (!ultimo) status("");
    receber({ type: "state", state: server.state });
    if (ultimo !== server.state) {
      ultimo = server.state;
      if (ultimo === "running") {
        log(`Paper ${server.minecraftVersion} iniciado na porta ${server.port}.`);
        log("Mundo carregado. Pronto para receber jogadores.");
      } else log("Aguardando o servidor ficar ligado.");
    }
    if (ultimo === "running") {
      receber({
        type: "stats",
        memoryMb: Math.round(server.memoryMb * 0.6),
        cpuPercent: 10 + (tick % 6),
        players: 0,
      });
      if (++tick % 3 === 0) log("Progresso do mundo salvo.");
    }
  }
  void atualizar();
  const timer = setInterval(atualizar, 2000);
  return {
    enviar(command: string) {
      if (ultimo !== "running") return false;
      log(`> ${command}`);
      log(command === "list" ? "Nenhum jogador conectado." : "Comando recebido na simulação.");
      return true;
    },
    fechar() {
      ativo = false;
      clearInterval(timer);
    },
  };
}

export function conectar(id: string, eventos: Eventos) {
  if (SIMULADO) return simular(id, eventos);
  let socket: WebSocket;
  let fechado = false;
  let espera = 1;
  let aberto = 0;
  let timer: ReturnType<typeof setTimeout>;
  function abrir() {
    const url = new URL(`/api/v1/servers/${encodeURIComponent(id)}/console`, location.origin);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    socket = new WebSocket(url);
    socket.onopen = () => {
      aberto = Date.now();
      eventos.status("");
    };
    socket.onmessage = ({ data }) => {
      try {
        const frame = JSON.parse(data);
        if (frame.type === "log" && typeof frame.line !== "string") return;
        if (frame.type === "error" && typeof frame.message !== "string") return;
        eventos.receber(frame);
      } catch {
        eventos.status("Mensagem inválida. Reconectando…");
        socket.close();
      }
    };
    socket.onclose = ({ code }) => {
      if (fechado) return;
      if (aberto && Date.now() - aberto >= 10000) espera = 1;
      aberto = 0;
      if (code === 4401) return eventos.entrar();
      if (code === 4404) return eventos.status("Servidor não encontrado.");
      const motivo = code === 4502 ? "Máquina sem resposta." : "Conexão perdida.";
      eventos.status(`${motivo} Nova tentativa em ${espera} s.`);
      timer = setTimeout(abrir, espera * 1000);
      espera = Math.min(30, espera * 2);
    };
  }
  abrir();
  return {
    enviar(command: string) {
      if (socket.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify({ type: "command", command }));
      return true;
    },
    fechar() {
      fechado = true;
      clearTimeout(timer);
      socket.close();
    },
  };
}
