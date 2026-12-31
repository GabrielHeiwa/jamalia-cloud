import { request } from "./http";

// Tipos copiados do contrato (docs/api/openapi.yaml, Backups). Mudou o contrato? Mude aqui também.
export interface Backup {
  id: string;
  kind: "daily" | "publish" | "before_revert" | "manual";
  /** Só em `daily`: o primeiro da semana, que conta também entre os 4 semanais. */
  weekly: boolean;
  status: "creating" | "ready" | "failed";
  failure: "gravacao_nao_pausada" | "maquina_indisponivel" | "copia_falhou" | "sem_resposta" | null;
  /** Etiqueta (E2-06): a revisão aplicada no servidor quando o backup foi feito. */
  revision: number | null;
  minecraftVersion: string;
  paperBuild: number;
  /** `null` até ficar pronto. */
  sizeBytes: number | null;
  note: string | null;
  createdAt: string;
  finishedAt: string | null;
  lastRestore: {
    status: "restoring" | "done" | "failed";
    startedAt: string;
    finishedAt: string | null;
  } | null;
}
export interface Backups {
  backups: Backup[];
  /** Backup sendo restaurado agora; `null` se nenhum. */
  restoring: string | null;
  /** Pasta de backups em uso na máquina. */
  directory: string;
  /** Hora do backup diário, no fuso da API. */
  dailyHour: number;
  retention: { daily: number; weekly: number; publish: number; before_revert: number };
}

export function backups(id: string) {
  const base = `/servers/${encodeURIComponent(id)}/backups`;
  return {
    list: () => request<Backups>(base),
    /** Manual (E2-08): só sai quando o dono apaga. Responde com o backup ainda `creating`. */
    create: (note?: string) => request<Backup>(base, { method: "POST", body: note ? { note } : {} }),
    /** G-06: `confirm` é o nome que o dono digitou; a API recusa com 422 se não for igual. */
    restore: (backupId: string, confirm: string) =>
      request<Backup>(`${base}/${encodeURIComponent(backupId)}/restore`, {
        method: "POST",
        body: { confirm },
      }),
    remove: (backupId: string, confirm: string) =>
      request<void>(`${base}/${encodeURIComponent(backupId)}?${new URLSearchParams({ confirm })}`, {
        method: "DELETE",
      }),
  };
}
