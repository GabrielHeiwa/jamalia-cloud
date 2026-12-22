import { CircleAlert } from "lucide-react";
import type { ApiError } from "@/lib/api";
import styles from "../app/(painel)/tela.module.css";

/** Barras cinzas no lugar das linhas enquanto a tabela carrega. */
export function LinhasCarregando({ colunas }: { colunas: number }) {
  return (
    <tr className={styles.skeletonRow}>
      <td colSpan={colunas}>
        <span className={styles.skeletonStack} role="status" aria-label="Carregando">
          <span className="skeleton" />
          <span className="skeleton" />
          <span className="skeleton" />
        </span>
      </td>
    </tr>
  );
}

/** Erro ao carregar, com o texto da API e um botão para tentar de novo. */
export function ErroAoCarregar({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  return (
    <div className={`notice notice-error ${styles.error}`} role="alert">
      <span className={styles.errorText}>
        <CircleAlert />
        {error.message}
      </span>
      <button type="button" className="btn" onClick={onRetry}>
        Tentar de novo
      </button>
    </div>
  );
}
