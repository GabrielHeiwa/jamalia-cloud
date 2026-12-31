import type { Backup } from "@/lib/api/backups";

/** Como as abas Backups e Revisões escrevem um backup. */
export const data = (iso: string) =>
  new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

/** O diário que abre a semana conta também entre os semanais (E2-07). */
export const tipo = (b: Backup) =>
  b.kind === "daily"
    ? b.weekly
      ? "Diário e semanal"
      : "Diário"
    : { publish: "Antes de publicar", before_revert: "Antes de voltar", manual: "Manual" }[b.kind];

/** "o backup de 20/12/2026, 01:05 (revisão 3)": como as janelas e os avisos chamam um backup. */
export const qual = (x: Backup) =>
  `o backup de ${data(x.createdAt)}${x.revision ? ` (revisão ${x.revision})` : ""}`;
