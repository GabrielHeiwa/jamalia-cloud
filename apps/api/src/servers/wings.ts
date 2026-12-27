import type { Config } from "../config.js";
import type { machines, servers } from "../db/schema.js";
import { wingsUrl } from "../machines/monitor.js";
import { decryptSecret } from "../machines/secret-box.js";

type Machine = typeof machines.$inferSelect;
type ServerRow = typeof servers.$inferSelect;

/** O Wings não respondeu (rede, tempo esgotado ou erro 5xx). A API devolve 502. */
export class WingsUnavailable extends Error {}

/** O Wings respondeu com erro 4xx; `status` diz qual. */
export class WingsRejected extends Error {
  constructor(readonly status: number) {
    super(`Wings respondeu HTTP ${status}`);
  }
}

export interface WingsCall {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  json?: unknown;
  body?: BodyInit;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

/** Chama a API do Wings da máquina com o token dela. Erros viram WingsUnavailable ou WingsRejected. */
export async function wingsFetch(machine: Machine, key: Buffer, path: string, call: WingsCall = {}) {
  const token = decryptSecret(key, machine.tokenEncrypted, machine.tokenId);
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: "application/json" };
  if (call.json !== undefined) headers["content-type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(wingsUrl(machine, path), {
      method: call.method ?? "GET",
      headers: { ...headers, ...call.headers },
      body: call.json !== undefined ? JSON.stringify(call.json) : call.body,
      redirect: "error",
      signal: AbortSignal.timeout(call.timeoutMs ?? 10_000),
    });
  } catch (error) {
    throw new WingsUnavailable("O Wings não respondeu", { cause: error });
  }
  if (response.status >= 500) throw new WingsUnavailable(`Wings respondeu HTTP ${response.status}`);
  if (!response.ok) throw new WingsRejected(response.status);
  return response;
}

// Pelican usa -XX:MaxRAMPercentage; 85% deixa folga para a memória fora do heap do Java.
const INVOCATION =
  "java -Xms128M -XX:MaxRAMPercentage=85.0 -Dterminal.jline=false -Dterminal.ansi=true -jar server.jar";

/** Configuração do servidor no formato que o Wings 1.0.0 lê em GET /api/remote/servers/{uuid}. */
export function wingsServerConfig(server: ServerRow, config: Config) {
  const ip = config.gameBindIp;
  return {
    settings: {
      uuid: server.id,
      meta: { name: server.name, description: "" },
      suspended: false,
      invocation: INVOCATION,
      skip_egg_scripts: false,
      environment: {
        MINECRAFT_VERSION: server.minecraftVersion,
        PAPER_BUILD: String(server.paperBuild),
        PAPER_URL: server.jarUrl,
        PAPER_SHA256: server.jarSha256,
        EULA_ACCEPTED_AT: server.eulaAcceptedAt?.toISOString() ?? "",
      },
      // O Wings 1.0.0 dá ao container o nome do id do servidor (sem prefixo possível);
      // a instalação dona do container fica nesta label.
      labels: {
        "io.jamalia.managed": "true",
        "io.jamalia.instance": config.instance,
        "io.jamalia.server": server.id,
      },
      // Só a porta do jogo fica aberta (G-08).
      allocations: {
        force_outgoing_ip: false,
        default: { ip, port: server.port },
        mappings: { [ip]: [server.port] },
      },
      // Limite de memória (G-05), sem swap; o Wings soma uma pequena folga.
      // CPU em % de um núcleo vira cota do Docker. O disco o Docker não limita: o Wings soma o
      // tamanho da pasta e, passado o limite, desliga o servidor e recusa ligar e gravar pelo painel.
      build: {
        memory_limit: server.memoryMb,
        swap: 0,
        io_weight: 500,
        // A revisão pode ter limites próprios; sem eles, vale o padrão da instalação.
        cpu_limit: server.cpuPercent ?? config.gameCpuPercent,
        disk_space: server.diskMb ?? config.gameDiskMb,
        threads: "",
        oom_killer: true,
      },
      crash_detection_enabled: true,
      mounts: [],
      egg: { id: "jamalia-paper", file_denylist: [], features: { eula: ["You need to agree to the EULA"] } },
      container: { image: server.image },
    },
    process_configuration: {
      startup: { done: [")! For help, type "], user_interaction: [], strip_ansi: false },
      // "stop" salva o mundo antes de desligar.
      stop: { type: "command", value: "stop" },
      configs: [
        {
          file: "server.properties",
          parser: "properties",
          // O Wings só troca {{config.*}}; a porta vai já escrita, como o painel do Pelican faz.
          replace: [
            { match: "server-ip", replace_with: "0.0.0.0" },
            { match: "server-port", replace_with: String(server.port) },
            { match: "query.port", replace_with: String(server.port) },
          ],
        },
      ],
    },
  };
}

/** Alpine fixado por digest só para baixar e conferir o Paper. */
export const INSTALL_IMAGE =
  "alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f";

/**
 * Roda uma vez, na pasta do servidor (/mnt/server). Os dados chegam por variáveis de ambiente,
 * nunca colados no texto do script. Baixa o Paper, confere o SHA-256, liga a lista de jogadores
 * permitidos (E1-13) e, se o dono aceitou, grava o eula.txt antes da primeira partida (E1-08).
 */
export const INSTALL_SCRIPT = `#!/bin/ash
set -eu
cd /mnt/server
# A instalação roda como root; no fim (mesmo com erro) os arquivos voltam para o dono da pasta,
# o mesmo usuário do Wings, que não é root e não conseguiria assumi-los depois.
trap 'chown -R "$(stat -c %u:%g /mnt/server)" /mnt/server' EXIT
echo "Baixando o Paper $MINECRAFT_VERSION (build $PAPER_BUILD)"
wget -q -O server.jar.part "$PAPER_URL"
echo "$PAPER_SHA256  server.jar.part" | sha256sum -c -
mv server.jar.part server.jar
[ -f server.properties ] || printf 'white-list=true\\nenforce-whitelist=true\\n' > server.properties
[ -f whitelist.json ] || echo '[]' > whitelist.json
if [ -n "$EULA_ACCEPTED_AT" ]; then
  printf '# Aceita pelo dono no painel Jamalia Cloud em %s.\\n# https://aka.ms/MinecraftEULA\\neula=true\\n' "$EULA_ACCEPTED_AT" > eula.txt
fi
echo "Instalação concluída"
`;

/** Mesmo texto do eula.txt que a instalação grava, para o aceite feito depois. */
export function eulaFile(acceptedAt: Date): string {
  return `# Aceita pelo dono no painel Jamalia Cloud em ${acceptedAt.toISOString()}.\n# https://aka.ms/MinecraftEULA\neula=true\n`;
}
