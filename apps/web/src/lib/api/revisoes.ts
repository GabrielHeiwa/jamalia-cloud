import type { Backup } from "./backups";
import { ApiError, request } from "./http";

// Tipos copiados do contrato (docs/api/openapi.yaml, rascunho e revisões).
export interface ServerConfig {
  minecraftVersion: string;
  paperBuild: number;
  memoryMb: number;
  /** 100 = 1 núcleo, 0 = sem limite, null = padrão da instalação. */
  cpuPercent: number | null;
  /** 0 = sem limite, null = padrão da instalação. */
  diskMb: number | null;
  properties: Record<string, string>;
  /** Só o nome das senhas guardadas: o valor nunca vem. */
  secretKeys: string[];
  plugins: { name: string; version: string; source?: string; sha256?: string }[];
}
export type Needs = "nothing" | "live" | "restart" | "reinstall";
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
  /** Por que o efeito é esse, inclusive o que ficou pendente de uma publicação que falhou. */
  reasons: string[];
  downgrade: boolean;
}
/** Prévia de voltar: a revisão base e a versão vão juntas no pedido, para a API saber que nada mudou. */
export interface Preview extends Comparison {
  baseRevision: number;
  version: string;
}
export interface Draft extends Comparison {
  saved: boolean;
  baseRevision: number;
  /** Identifica a prévia: muda a cada gravação e quando outra revisão chega ao servidor. */
  version: string;
  config: ServerConfig;
  updatedAt: string | null;
  updatedBy: string | null;
}
export interface DraftInput {
  minecraftVersion: string;
  memoryMb: number;
  cpuPercent: number | null;
  diskMb: number | null;
  properties: Record<string, string>;
  /** Texto define, null apaga, a que não vier fica como está. */
  secrets: Record<string, string | null>;
}

/** 409 `previa_desatualizada` traz a prévia de agora (StalePreview), lida também do disco da máquina. */
export const previaNova = (err: unknown) =>
  err instanceof ApiError && err.code === "previa_desatualizada"
    ? (err.body as { preview?: Preview & { baseRevision: number } } | undefined)?.preview
    : undefined;

/** Igual à API: chave com password, passwd, secret ou token é senha. */
export const ehSenha = (key: string) => /password|passwd|secret|token/i.test(key);

export interface RevisionSummary {
  number: number;
  createdAt: string;
  author: string | null;
  note: string | null;
  restoredFrom: number | null;
}
export interface Revisions {
  currentRevision: number;
  appliedRevision: number | null;
  revisions: RevisionSummary[];
}
export interface Published {
  revision: RevisionSummary;
  applied: "next_start" | "live" | "restarted" | "reinstalling";
  /** O backup do mundo feito antes de publicar ou de voltar (E2-04). */
  backup?: Backup;
}
/** Voltar traz também os backups prontos da revisão de destino (E2-05). */
export interface Reverted extends Published {
  backups?: Backup[];
}

export function revisoes(id: string) {
  const base = `/servers/${encodeURIComponent(id)}`;
  return {
    draft: () => request<Draft>(`${base}/draft`),
    save: (body: DraftInput) => request<Draft>(`${base}/draft`, { method: "PUT", body }),
    discard: () => request<void>(`${base}/draft`, { method: "DELETE" }),
    publish: (body: { baseRevision: number; version: string; confirmDowngrade: boolean; note?: string }) =>
      request<Published>(`${base}/draft/publish`, { method: "POST", body }),
    list: () => request<Revisions>(`${base}/revisions`),
    get: (n: number) => request<RevisionSummary & { config: ServerConfig }>(`${base}/revisions/${n}`),
    diff: (n: number) => request<Preview>(`${base}/revisions/${n}/diff`),
    restore: (n: number, body: { baseRevision: number; version: string; confirmDowngrade: boolean }) =>
      request<Reverted>(`${base}/revisions/${n}/restore`, { method: "POST", body }),
    /** `revision` é a pendente que a tela mostra; `version`, a da prévia de um 409 que o dono confirmou. */
    apply: (body: { revision: number; version?: string }) =>
      request<Published>(`${base}/revisions/apply`, { method: "POST", body }),
  };
}
