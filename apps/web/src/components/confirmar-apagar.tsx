"use client";

import { CircleAlert, Trash2 } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
import styles from "./confirmar-apagar.module.css";

type Props = {
  /** O que vai ser apagado, ex.: "o servidor". */
  what: string;
  /** Texto que o dono precisa digitar para confirmar (G-06). */
  name: string;
  consequence: string;
  /** Recebe o nome digitado, para a API conferir de novo. */
  onConfirm: (typed: string) => Promise<void>;
};

/** Apagar sempre pede confirmação escrita: o dono digita o nome antes de o botão liberar. */
export function ConfirmarApagar({ what, name, consequence, onConfirm }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);

  function open() {
    setTyped("");
    setError("");
    dialog.current?.showModal();
  }

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (typed !== name) return;
    setSending(true);
    try {
      await onConfirm(typed);
      dialog.current?.close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível apagar.");
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <button type="button" className="btn btn-quiet-danger" onClick={open}>
        <Trash2 />
        Apagar {what}
      </button>
      <dialog ref={dialog} className={styles.dialog} aria-labelledby="apagar-titulo">
        <form onSubmit={confirm} className={styles.body}>
          <h2 id="apagar-titulo">Apagar {what}?</h2>
          <p>{consequence}</p>
          <div className="field">
            <label htmlFor="apagar-nome">
              Para confirmar, digite <strong className="mono">{name}</strong>
            </label>
            <input
              id="apagar-nome"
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
              Cancelar
            </button>
            <button type="submit" className="btn btn-danger" disabled={typed !== name || sending}>
              {sending ? "Apagando…" : `Apagar ${what}`}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
