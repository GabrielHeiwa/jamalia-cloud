export interface Config {
  host: string;
  port: number;
  databaseUrl: string;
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
  return {
    host: env.API_HOST ?? "0.0.0.0",
    port: integer(env, "API_PORT", 3000),
    databaseUrl: required(env, "DATABASE_URL"),
    logLevel: env.LOG_LEVEL ?? "info",
  };
}
