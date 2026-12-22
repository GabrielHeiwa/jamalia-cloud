// Versões e downloads do Paper pela API Fill v3 (https://fill.papermc.io), sem chave.

/** Imagens do Java (yolks do Pelican) fixadas por digest. Atualize lendo as notas de cada uma. */
export const JAVA_IMAGES: Record<number, string> = {
  25: "ghcr.io/pelican-eggs/yolks:java_25@sha256:b53bfae07e6012751233fd7da8f5446a3e6229a6a363418c597513a58d73c789",
  21: "ghcr.io/pelican-eggs/yolks:java_21@sha256:bb2d0c02e62ca304dea04bf019830a19bd19f321e885c7dfc85b9c63057e68d8",
  17: "ghcr.io/pelican-eggs/yolks:java_17@sha256:f7a37c924f320d56cb6263904d585ac1a221fdfece399548c5df22121122f6d4",
};

// O Paper pede que todo programa se identifique.
const USER_AGENT = "jamalia-cloud/0.1 (painel de servidores de jogos)";
const TIMEOUT_MS = 10_000;
const CACHE_MS = 5 * 60_000;
// Só versões finais, como 1.21.4 ou 26.1.2; nada de pre, rc ou snapshot.
const STABLE = /^\d+(\.\d+){1,2}$/;
// O arquivo só pode vir do armazenamento oficial do Paper.
const DOWNLOAD = /^https:\/\/fill-data\.papermc\.io\/v1\/objects\/[0-9a-f]{64}\/[A-Za-z0-9._-]+\.jar$/;

export class PaperUnavailable extends Error {}

export interface MinecraftVersion {
  version: string;
  javaVersion: number;
}

export interface PaperBuild {
  build: number;
  url: string;
  sha256: string;
}

async function getJson(url: string): Promise<unknown> {
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json", "user-agent": USER_AGENT },
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } catch (error) {
    throw new PaperUnavailable("A API do Paper não respondeu", { cause: error });
  }
}

/** Menor imagem de Java que atende o mínimo pedido pela versão; null se nenhuma servir. */
export function javaFor(minimum: number): number | null {
  const options = Object.keys(JAVA_IMAGES)
    .map(Number)
    .filter((java) => java >= minimum)
    .sort((a, b) => a - b);
  return options[0] ?? null;
}

let cache: { at: number; base: string; versions: MinecraftVersion[] } | null = null;
// Quantas versões o catálogo consulta ao mesmo tempo na API do Paper.
const PARALLEL = 8;

/** Aplica `fn` a cada item, com no máximo `limit` chamadas ao mesmo tempo, mantendo a ordem. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) results[i] = await fn(items[i] as T);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * Versões finais com Java disponível e build estável, da mais nova para a mais antiga (ordem da API).
 * Uma versão nova costuma ter só builds de teste (ALPHA ou BETA) por semanas; ela só entra quando o
 * build mais novo for estável, que é o mesmo que `latestBuild` exige para criar o servidor.
 */
export async function listVersions(baseUrl: string): Promise<MinecraftVersion[]> {
  if (cache && cache.base === baseUrl && Date.now() - cache.at < CACHE_MS) return cache.versions;
  const body = (await getJson(`${baseUrl}/v3/projects/paper/versions`)) as {
    versions?: { version?: { id?: unknown; java?: { version?: { minimum?: unknown } } } }[];
  } | null;
  const candidates: MinecraftVersion[] = [];
  for (const item of body?.versions ?? []) {
    const id = item.version?.id;
    const minimum = item.version?.java?.version?.minimum;
    // Versões que pedem Java 8 ou 11 (1.16 e anteriores) podem não abrir no Java 17; ficam de fora.
    if (typeof id !== "string" || !STABLE.test(id) || typeof minimum !== "number" || minimum < 16) continue;
    const javaVersion = javaFor(minimum);
    if (javaVersion !== null) candidates.push({ version: id, javaVersion });
  }
  const builds = await mapLimit(candidates, PARALLEL, (c) => latestBuild(baseUrl, c.version));
  const versions = candidates.filter((_, i) => builds[i] !== null);
  cache = { at: Date.now(), base: baseUrl, versions };
  return versions;
}

/** Build estável mais novo da versão, com o link oficial e o SHA-256; null se não houver. */
export async function latestBuild(baseUrl: string, version: string): Promise<PaperBuild | null> {
  if (!STABLE.test(version)) return null;
  const body = (await getJson(`${baseUrl}/v3/projects/paper/versions/${version}/builds/latest`)) as {
    id?: unknown;
    channel?: unknown;
    downloads?: { "server:default"?: { url?: unknown; checksums?: { sha256?: unknown } } };
  } | null;
  const download = body?.downloads?.["server:default"];
  const url = download?.url;
  const sha256 = download?.checksums?.sha256;
  if (
    typeof body?.id !== "number" ||
    body.channel !== "STABLE" ||
    typeof url !== "string" ||
    !DOWNLOAD.test(url) ||
    typeof sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(sha256)
  ) {
    return null;
  }
  return { build: body.id, url, sha256 };
}
