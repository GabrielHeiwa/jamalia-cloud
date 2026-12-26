import type { RevisionConfig } from "../db/schema.js";

/** O que publicar faz no servidor, do mais leve para o mais pesado. */
export type Needs = "nothing" | "live" | "restart" | "reinstall";
const WEIGHT: Record<Needs, number> = { nothing: 0, live: 1, restart: 2, reinstall: 3 };

export interface Change {
  kind: "setting" | "property" | "secret";
  key: string;
  change: "added" | "removed" | "changed";
  from?: string | number | null;
  to?: string | number | null;
}

export interface Comparison {
  changes: Change[];
  needs: Needs;
  downgrade: boolean;
}

/** Ordena versões como 1.20.6, 1.21.4 e 26.1 pelos números. */
export function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff) return Math.sign(diff);
  }
  return 0;
}

// Configurações na ordem da tela e o que cada uma pede ao mudar.
const SETTINGS = [
  ["minecraftVersion", "reinstall"],
  ["paperBuild", "reinstall"],
  ["memoryMb", "restart"],
  ["cpuPercent", "live"],
  ["diskMb", "live"],
] as const;

function diffKeys(from: Record<string, string>, to: Record<string, string>) {
  const keys = [...new Set([...Object.keys(from), ...Object.keys(to)])].sort();
  return keys.flatMap((key) => {
    const [a, b] = [from[key], to[key]];
    if (a === b) return [];
    const change = a === undefined ? "added" : b === undefined ? "removed" : "changed";
    return [{ key, change, from: a, to: b } as const];
  });
}

/**
 * O que muda de `from` para `to` e o que isso pede ao servidor. Senhas entram só pelo nome:
 * as diferenças nunca levam o valor de uma senha.
 */
export function compare(
  from: RevisionConfig,
  fromSecrets: Record<string, string>,
  to: RevisionConfig,
  toSecrets: Record<string, string>,
): Comparison {
  const changes: Change[] = [];
  let needs: Needs = "nothing";
  const need = (level: Needs) => {
    if (WEIGHT[level] > WEIGHT[needs]) needs = level;
  };
  for (const [key, level] of SETTINGS) {
    if (from[key] === to[key]) continue;
    changes.push({ kind: "setting", key, change: "changed", from: from[key], to: to[key] });
    need(level);
  }
  // O jar e a imagem do Java acompanham a versão; mudam sozinhos só se o painel trocar o build.
  if (from.jarSha256 !== to.jarSha256 || from.image !== to.image) need("reinstall");
  if (JSON.stringify(from.plugins) !== JSON.stringify(to.plugins)) {
    changes.push({ kind: "setting", key: "plugins", change: "changed" });
    need("restart");
  }
  for (const { key, change, from: a, to: b } of diffKeys(from.properties, to.properties)) {
    changes.push({
      kind: "property",
      key,
      change,
      ...(a === undefined ? {} : { from: a }),
      ...(b === undefined ? {} : { to: b }),
    });
    need("restart");
  }
  for (const { key, change } of diffKeys(fromSecrets, toSecrets)) {
    changes.push({ kind: "secret", key, change });
    need("restart");
  }
  return { changes, needs, downgrade: compareVersions(to.minecraftVersion, from.minecraftVersion) < 0 };
}
