// Leitura e escrita do server.properties (formato .properties do Java, uma chave por linha).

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

/** Chave e valor de uma linha `chave=valor` (ou `chave: valor`); null para comentário e linha vazia. */
function entry(line: string): [string, string] | null {
  const trimmed = line.trimStart();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("!")) return null;
  const match =
    /^((?:\\.|[^=:\s\\])+)\s*[=:\s]\s*(.*)$/.exec(trimmed) ?? /^((?:\\.|[^=:\s\\])+)$/.exec(trimmed);
  if (!match?.[1]) return null;
  return [unescapeJava(match[1]), unescapeJava(match[2] ?? "")];
}

export function parseProperties(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const found = entry(line);
    if (found) result[found[0]] = found[1];
  }
  return result;
}

/** Valor pronto para uma linha `chave=valor`. */
export const encode = (value: string) =>
  value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/^ /, "\\ ");

/**
 * Grava `set` no texto do arquivo e tira as chaves de `remove`. Comentários e chaves que a
 * revisão não conhece (como as que o painel controla) ficam onde estão; chave nova vai no fim.
 */
export function mergeProperties(text: string, set: Record<string, string>, remove: Iterable<string>) {
  // Chave repetida: o Java fica com a última linha; aqui fica uma só, com o valor novo.
  const removed = new Set(remove);
  const pending = new Map(Object.entries(set));
  const lines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const key = entry(line)?.[0];
    if (key === undefined) lines.push(line);
    else if (pending.has(key)) {
      lines.push(`${key}=${encode(pending.get(key) ?? "")}`);
      pending.delete(key);
      removed.add(key);
    } else if (!removed.has(key)) lines.push(line);
  }
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  for (const [key, value] of pending) lines.push(`${key}=${encode(value)}`);
  return lines.length ? `${lines.join("\n")}\n` : "";
}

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
