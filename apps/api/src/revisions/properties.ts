// Leitura e escrita do server.properties (formato .properties do Java).

/** Senhas: nunca vão para o git, as diferenças ou a tela. */
export const isSecretKey = (key: string) => /password|passwd|secret|token/i.test(key);

/**
 * Chaves que o painel controla: a porta vem do servidor e a lista de jogadores tem tela
 * própria (Jogadores permitidos). Ficam fora das revisões.
 */
export const MANAGED_KEYS = new Set(["server-ip", "server-port", "query.port", "white-list"]);

const ESCAPES: Record<string, string> = { t: "\t", n: "\n", r: "\r", f: "\f" };

function unescapeJava(value: string): string {
  return value.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_, code: string) =>
    code.length === 5 ? String.fromCharCode(Number.parseInt(code.slice(1), 16)) : (ESCAPES[code] ?? code),
  );
}

/** Uma entrada do arquivo: as linhas como estão no disco e o texto juntado como o Java junta. */
export interface Block {
  lines: string[];
  text: string;
}

/**
 * Junta as linhas como o Java: uma linha que termina com um número ímpar de barras continua na
 * seguinte, sem os espaços do começo dela. Comentário não continua.
 */
export function blocks(text: string): Block[] {
  const result: Block[] = [];
  let open: Block | undefined;
  for (const line of text.split(/\r\n|\r|\n/)) {
    const piece = open ? line.replace(/^[ \t\f]+/, "") : line;
    const block = open ?? { lines: [], text: "" };
    block.lines.push(line);
    block.text += piece;
    const slashes = /\\*$/.exec(piece)?.[0].length ?? 0;
    const comment = !open && /^[ \t\f]*[#!]/.test(line);
    open = !comment && slashes % 2 === 1 ? block : undefined;
    if (open) block.text = block.text.slice(0, -1);
    else result.push(block);
  }
  if (open) result.push(open);
  return result;
}

/**
 * Chave e valor de `chave=valor`, `chave: valor` ou `chave valor`; null para comentário e linha
 * vazia. Como no Java, a chave termina no primeiro `=`, `:` ou espaço sem barra antes.
 */
export function entry(text: string): [string, string] | null {
  const trimmed = text.replace(/^[ \t\f]+/, "");
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("!")) return null;
  const match = /^((?:\\.|[^=:\s\\])+)[ \t\f]*(?:[=:][ \t\f]*)?(.*)$/.exec(trimmed);
  if (!match?.[1]) return null;
  return [unescapeJava(match[1]), unescapeJava(match[2] ?? "")];
}

export function parseProperties(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const block of blocks(text)) {
    const found = entry(block.text);
    if (found) result[found[0]] = found[1];
  }
  return result;
}

/** Valor pronto para uma linha `chave=valor`. */
export const encode = (value: string) =>
  value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/^ /, "\\ ");

/** O server.properties para a tela, com o valor das senhas trocado por `********`. */
export function maskSecrets(text: string): string {
  let hiding = false;
  return text
    .split("\n")
    .flatMap((line) => {
      // Linha que termina em barra invertida continua o valor na de baixo: some junto com a senha.
      const continues = /(^|[^\\])(\\\\)*\\\r?$/.test(line);
      if (hiding) {
        hiding = continues;
        return [];
      }
      const key = entry(line.replace(/\r$/, ""))?.[0];
      if (!key || !isSecretKey(key)) return [line];
      hiding = continues;
      return [`${key}=********${line.endsWith("\r") ? "\r" : ""}`];
    })
    .join("\n");
}

/** Separa o arquivo em chaves da revisão e senhas, sem as chaves que o painel controla. */
export function splitProperties(text: string) {
  const properties: Record<string, string> = {};
  const secrets: Record<string, string> = {};
  for (const [key, value] of Object.entries(parseProperties(text))) {
    if (MANAGED_KEYS.has(key)) continue;
    if (isSecretKey(key)) secrets[key] = value;
    else properties[key] = value;
  }
  return { properties, secrets };
}
