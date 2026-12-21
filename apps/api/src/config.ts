export interface Config {
  host: string;
  port: number;
  databaseUrl: string;
  /** Código de uso único para criar a conta do dono no primeiro acesso. */
  setupToken: string;
  cookieSecure: boolean;
  sessionTtlHours: number;
  logLevel: string;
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
  };
}
