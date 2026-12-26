import { request } from "./http";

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
  downgrade: boolean;
}
export interface Draft extends Comparison {
  saved: boolean;
  baseRevision: number;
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
}

/** Igual à API: chave com password, passwd, secret ou token é senha. */
export const ehSenha = (key: string) => /password|passwd|secret|token/i.test(key);

export function revisoes(id: string) {
  const base = `/servers/${encodeURIComponent(id)}`;
  return {
    draft: () => request<Draft>(`${base}/draft`),
    save: (body: DraftInput) => request<Draft>(`${base}/draft`, { method: "PUT", body }),
    discard: () => request<void>(`${base}/draft`, { method: "DELETE" }),
    publish: (body: { baseRevision: number; confirmDowngrade: boolean; note?: string }) =>
      request<Published>(`${base}/draft/publish`, { method: "POST", body }),
    list: () => request<Revisions>(`${base}/revisions`),
    get: (n: number) => request<RevisionSummary & { config: ServerConfig }>(`${base}/revisions/${n}`),
    diff: (n: number) => request<Comparison>(`${base}/revisions/${n}/diff`),
    restore: (n: number, body: { baseRevision: number; confirmDowngrade: boolean }) =>
      request<Published>(`${base}/revisions/${n}/restore`, { method: "POST", body }),
    apply: () => request<Published>(`${base}/revisions/apply`, { method: "POST" }),
  };
}
