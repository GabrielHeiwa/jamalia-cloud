export interface Config {
  host: string;
  port: number;
  databaseUrl: string;
  /** Código de uso único para criar a conta do dono no primeiro acesso. */
  setupToken: string;
  cookieSecure: boolean;
  sessionTtlHours: number;
  logLevel: string;
  /** Prefixo desta instalação (JAMALIA_INSTANCE); vai na label io.jamalia.instance dos containers de jogo. */
  instance: string;
  /** Limite de CPU de cada servidor de jogo, em % de um núcleo (200 = 2 núcleos). Padrão 0: sem limite. */
  gameCpuPercent: number;
  /** Limite de disco de cada servidor de jogo, em MiB. Padrão 0: sem limite. O Wings confere, não o Docker. */
  gameDiskMb: number;
  /** Chave de 32 bytes que cifra no banco os tokens das máquinas. Sem ela, não dá para cadastrar máquina. */
  secretKey: Buffer | null;
  /** Endereço do painel visto pelo Wings; vai no config.yml de cada máquina. */
  wingsPanelUrl: string;
  /** Rede Docker onde o Wings coloca os servidores de jogo. */
  wingsNetwork: string;
  wingsHost: string;
  /** API de downloads do Paper (Fill v3). Nos testes, aponta para um servidor falso. */
  paperApiUrl: string;
  /** API de contas da Mojang, que dá o UUID pelo nome do jogador (E1-13). Nos testes, um servidor falso. */
  mojangApiUrl: string;
  /** IP da máquina onde a porta do jogo abre. 0.0.0.0 deixa os amigos entrarem (E1-12). */
  gameBindIp: string;
  /** Endereços do painel no navegador. O console só aceita WebSocket aberto por eles (ou pelo próprio endereço da API). */
  panelOrigins: string[];
  /**
   * Onde a API confere se a porta do jogo está livre na máquina do Wings local (o Docker desta
   * máquina; no Compose, host.docker.internal). Máquinas de fora são conferidas pelo endereço do
   * Wings delas. Vazio: só confere as portas já usadas no painel.
   */
  portCheckHost: string | null;
  /** Primeira porta que o formulário sugere (padrão 25565, a do Minecraft). */
  firstGamePort: number;
  /** Pasta dos repositórios git de revisões, um por servidor (E2-03). */
  revisionsDir: string;
  /** Hora do backup diário (E2-07), de 0 a 23, no fuso da API. */
  backupDailyHour: number;
  /** Quanto publicar e voltar esperam o backup do mundo terminar (E2-07), em segundos. */
  backupWaitSeconds: number;
}

type Env = Record<string, string | undefined>;

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Variável de ambiente ${name} não definida`);
  return value;
}

function integer(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Variável de ambiente ${name} precisa ser um inteiro positivo`);
  }
  return value;
}

/** Inteiro maior ou igual a zero; zero desliga o limite. */
function limit(env: Env, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Variável de ambiente ${name} precisa ser um inteiro (0 = sem limite)`);
  }
  return value;
}

function hour(env: Env, name: string, fallback: number): number {
  const value = limit(env, name, fallback);
  if (value > 23) throw new Error(`Variável de ambiente ${name} precisa ser uma hora de 0 a 23`);
  return value;
}

/** Mesmas regras do JAMALIA_INSTANCE no .env: letras minúsculas, números e hífen. */
function instance(env: Env): string {
  const value = env.INSTANCE?.trim() || "jamalia";
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(value)) {
    throw new Error("Variável de ambiente INSTANCE precisa ter só letras minúsculas, números e hífen");
  }
  return value;
}

export function loadConfig(env: Env = process.env): Config {
  const databaseUrl = required(env, "DATABASE_URL");
  const setupToken = required(env, "SETUP_TOKEN");
  if (setupToken.length < 24) {
    throw new Error("SETUP_TOKEN precisa ter pelo menos 24 caracteres");
  }
  return {
    host: env.API_HOST ?? "0.0.0.0",
    port: integer(env, "API_PORT", 3000),
    databaseUrl,
    setupToken,
    cookieSecure: env.COOKIE_SECURE !== "false",
    sessionTtlHours: integer(env, "SESSION_TTL_HOURS", 168),
    logLevel: env.LOG_LEVEL ?? "info",
    instance: instance(env),
    gameCpuPercent: limit(env, "GAME_CPU_PERCENT", 0),
    gameDiskMb: limit(env, "GAME_DISK_MB", 0),
    secretKey: secretKey(env),
    wingsPanelUrl: env.WINGS_PANEL_URL?.trim() || "http://api:3000",
    wingsHost: env.WINGS_HOST?.trim() || "127.0.0.1",
    wingsNetwork: env.WINGS_NETWORK?.trim() || "jamalia-wings",
    paperApiUrl: (env.PAPER_API_URL?.trim() || "https://fill.papermc.io").replace(/\/+$/, ""),
    mojangApiUrl: (env.MOJANG_API_URL?.trim() || "https://api.mojang.com").replace(/\/+$/, ""),
    gameBindIp: ipv4(env, "GAME_BIND_IP", "0.0.0.0"),
    panelOrigins: origins(env, "PANEL_ORIGINS", "http://localhost:8120,http://127.0.0.1:8120"),
    portCheckHost: env.PORT_CHECK_HOST?.trim() || null,
    firstGamePort: gamePort(env, "FIRST_GAME_PORT", 25565),
    revisionsDir: env.REVISIONS_DIR?.trim() || "data/revisions",
    backupDailyHour: hour(env, "BACKUP_DAILY_HOUR", 4),
    backupWaitSeconds: waitSeconds(env, "BACKUP_WAIT_SECONDS", 600),
  };
}

/** Até uma hora: depois disso o backup sem aviso já é dado como perdido (`sem_resposta`). */
function waitSeconds(env: Env, name: string, fallback: number): number {
  const value = integer(env, name, fallback);
  if (value > 3600) throw new Error(`Variável de ambiente ${name} precisa ficar entre 1 e 3600`);
  return value;
}

function gamePort(env: Env, name: string, fallback: number): number {
  const value = integer(env, name, fallback);
  if (value < 1024 || value > 65535)
    throw new Error(`Variável de ambiente ${name} precisa ficar entre 1024 e 65535`);
  return value;
}

function ipv4(env: Env, name: string, fallback: string): string {
  const value = env[name]?.trim() || fallback;
  if (!/^(\d{1,3})(\.\d{1,3}){3}$/.test(value) || value.split(".").some((part) => Number(part) > 255)) {
    throw new Error(`Variável de ambiente ${name} precisa ser um IPv4, como 0.0.0.0`);
  }
  return value;
}

function origins(env: Env, name: string, fallback: string): string[] {
  const list = (env[name]?.trim() || fallback).split(",").map((item) => item.trim().replace(/\/+$/, ""));
  for (const item of list) {
    let valid = false;
    try {
      valid = new URL(item).origin === item;
    } catch {}
    if (!valid)
      throw new Error(
        `Variável de ambiente ${name} precisa ser uma lista de endereços como http://localhost:8120`,
      );
  }
  return list;
}

function secretKey(env: Env): Buffer | null {
  const raw = env.SECRET_KEY?.trim();
  if (!raw) return null;
  if (!/^[0-9a-f]{64}$/i.test(raw)) {
    throw new Error("SECRET_KEY precisa ter 64 caracteres hexadecimais (gere com: openssl rand -hex 32)");
  }
  return Buffer.from(raw, "hex");
}
