import { ApiError } from "./http";
import type { Machine, MinecraftVersion, ResourcesApi, Server, ServerState } from "./tipos";

// API simulada para as rotas ainda "planejado" no contrato. Dados de exemplo, guardados só neste navegador.
// Segue os mesmos formatos e códigos de erro do docs/api/openapi.yaml, para a troca pela real ser só um ajuste.

const KEY = "jamalia:simulado:v1";
const pause = (ms = 250) => new Promise((resolve) => setTimeout(resolve, ms));

const MACHINES: Machine[] = [
  {
    id: "4b0f6c1e-8a51-4f0e-9a43-1f7c2d9e6a10",
    name: "Máquina principal",
    address: "203.0.113.10",
    status: "online",
    lastSeenAt: null,
    memoryTotalMb: 16384,
    diskFreeMb: 182000,
  },
  {
    id: "9d2e7a35-0c4b-4d8e-b6f1-5a3c8e2f7b21",
    name: "Máquina da sala",
    address: "203.0.113.24",
    status: "offline",
    lastSeenAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
    memoryTotalMb: 8192,
    diskFreeMb: 64000,
  },
];

const VERSIONS: MinecraftVersion[] = [
  { version: "1.21.4", javaVersion: 21 },
  { version: "1.21.1", javaVersion: 21 },
  { version: "1.20.6", javaVersion: 21 },
  { version: "1.20.4", javaVersion: 17 },
];

/** Cada servidor guarda os próximos estados com a hora em que entram, como faria o Wings. */
type Stored = Omit<Server, "state"> & { steps: { state: ServerState; at: number }[] };

function load(): Stored[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]") as Stored[];
  } catch {
    return [];
  }
}

const save = (servers: Stored[]) => localStorage.setItem(KEY, JSON.stringify(servers));

function current({ steps, ...server }: Stored): Server {
  const now = Date.now();
  const state = steps.filter((step) => step.at <= now).at(-1)?.state ?? "offline";
  return { ...server, state };
}

function find(id: string): Stored {
  const server = load().find((s) => s.id === id);
  if (!server) throw new ApiError(404, "nao_encontrado", "Servidor não encontrado.");
  return server;
}

function update(id: string, change: (server: Stored) => void) {
  const servers = load();
  const server = servers.find((s) => s.id === id);
  if (!server) throw new ApiError(404, "nao_encontrado", "Servidor não encontrado.");
  change(server);
  save(servers);
}

/** Ex.: sequence(["stopping", 0], ["offline", 3000]) = desligando agora, desligado em 3 s. */
function sequence(...states: [ServerState, number][]) {
  const steps: Stored["steps"] = [];
  let at = Date.now();
  for (const [state, wait] of states) {
    at += wait;
    steps.push({ state, at });
  }
  return steps;
}

export const simulado: ResourcesApi = {
  async listMachines() {
    await pause();
    const servers = load();
    return MACHINES.map((machine) => {
      const mine = servers.filter((s) => s.machineId === machine.id);
      return {
        ...machine,
        lastSeenAt: machine.lastSeenAt ?? new Date().toISOString(),
        serverCount: mine.length,
        memoryReservedMb: mine.reduce((sum, s) => sum + s.memoryMb, 0),
      };
    });
  },

  async listVersions() {
    await pause();
    return VERSIONS;
  },

  async listServers() {
    await pause();
    return load().map(current);
  },

  async getServer(id) {
    await pause(120);
    return current(find(id));
  },

  async createServer(body) {
    await pause(500);
    if (!body.eulaAccepted) {
      throw new ApiError(422, "eula_nao_aceita", "Para criar o servidor, aceite a licença do Minecraft.");
    }
    const machine = MACHINES.find((m) => m.id === body.machineId);
    if (!machine) throw new ApiError(400, "dados_invalidos", "Escolha uma máquina.");
    if (machine.status === "offline") {
      throw new ApiError(502, "maquina_indisponivel", `A máquina "${machine.name}" não está respondendo.`);
    }
    const servers = load();
    if (servers.some((s) => s.machineId === machine.id && s.port === body.port)) {
      throw new ApiError(
        409,
        "porta_em_uso",
        `A porta ${body.port} já é usada por outro servidor nesta máquina.`,
      );
    }
    const reserved = servers
      .filter((s) => s.machineId === machine.id)
      .reduce((sum, s) => sum + s.memoryMb, 0);
    if (machine.memoryTotalMb && reserved + body.memoryMb > machine.memoryTotalMb) {
      throw new ApiError(
        409,
        "memoria_insuficiente",
        "Esta máquina não tem memória livre para esse servidor.",
      );
    }
    const { eulaAccepted: _, ...fields } = body;
    const server: Stored = {
      ...fields,
      id: crypto.randomUUID(),
      game: "minecraft-java",
      flavor: "paper",
      joinAddress: `${machine.address}:${body.port}`,
      createdAt: new Date().toISOString(),
      steps: sequence(["installing", 0], ["offline", 6000]),
    };
    save([...servers, server]);
    return current(server);
  },

  async power(id, action) {
    await pause(200);
    update(id, (server) => {
      const state = current(server).state;
      if (state === "installing") {
        throw new ApiError(409, "servidor_instalando", "Espere a instalação terminar.");
      }
      if (action === "start") server.steps = sequence(["starting", 0], ["running", 4000]);
      if (action === "stop") server.steps = sequence(["stopping", 0], ["offline", 3000]);
      if (action === "restart") {
        server.steps = sequence(["stopping", 0], ["starting", 2500], ["running", 4000]);
      }
    });
  },

  async deleteServer(id, confirm) {
    await pause(300);
    if (find(id).name !== confirm) {
      throw new ApiError(422, "confirmacao_invalida", "O nome digitado não é igual ao do servidor.");
    }
    save(load().filter((s) => s.id !== id));
  },
};
