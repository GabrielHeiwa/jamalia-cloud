"use client";

import { CircleAlert } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import styles from "./confirmar-apagar.module.css";

type Props = {
  title: string;
  /** Texto que o dono precisa digitar para confirmar (G-06). */
  name: string;
  confirmLabel: string;
  busyLabel: string;
  /** Quando fechar sem confirmar é uma resposta ("Agora não"), não só desistir. */
  cancelLabel?: string;
  /** Vermelho só para apagar (The Perigo Rule); o resto usa o botão principal. */
  danger?: boolean;
  /** Pergunta opcional: fica no meio da página, sem travar o resto dela. */
  inline?: boolean;
  /** A consequência, em uma ou duas frases. */
  children: ReactNode;
  onClose: () => void;
  /** Recebe o nome digitado, para a API conferir de novo. Se der erro, a mensagem aparece na janela. */
  onConfirm: (typed: string) => Promise<void>;
};

/** Mesmo diálogo de apagar, aberto pela tela: serve para mais de uma linha e para outras ações sem volta. */
export function ConfirmarNome({
  title,
  name,
  confirmLabel,
  busyLabel,
  cancelLabel = "Cancelar",
  danger,
  inline,
  children,
  onClose,
  onConfirm,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const ids = useId();
  const [typed, setTyped] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);

  useEffect(() => {
    const el = dialog.current;
    if (el?.open) return;
    if (inline) {
      el?.show();
      el?.scrollIntoView({ block: "nearest" });
    } else el?.showModal();
  }, [inline]);

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (typed !== name || sending) return;
    setSending(true);
    setError("");
    try {
      await onConfirm(typed);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não deu certo. Tente de novo.");
      setSending(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className={`${styles.dialog} ${inline ? styles.inline : ""}`}
      aria-labelledby={`${ids}-titulo`}
      onClose={onClose}
    >
      <form onSubmit={confirm} className={styles.body}>
        <h2 id={`${ids}-titulo`}>{title}</h2>
        {children}
        <div className="field">
          <label htmlFor={`${ids}-nome`}>
            Para confirmar, digite <strong className="mono">{name}</strong>
          </label>
          <input
            id={`${ids}-nome`}
            className="input"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        {error && (
          <p className="notice notice-error" role="alert">
            <CircleAlert />
            {error}
          </p>
        )}
        <div className={styles.actions}>
          <button type="button" className="btn" onClick={() => dialog.current?.close()}>
            {cancelLabel}
          </button>
          <button
            type="submit"
            className={`btn ${danger ? "btn-danger" : "btn-primary"}`}
            disabled={typed !== name || sending}
          >
            {sending ? busyLabel : confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}
