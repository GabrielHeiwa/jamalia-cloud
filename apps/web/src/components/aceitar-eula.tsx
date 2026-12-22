"use client";

import { CircleAlert } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import styles from "./confirmar-apagar.module.css";

type Props = {
  open: boolean;
  onClose: () => void;
  /** Grava o aceite na API; o servidor liga em seguida. */
  onAccept: () => Promise<void>;
};

/** E1-08: o servidor está instalado, mas só liga depois de o dono aceitar a EULA do Minecraft. */
export function AceitarEula({ open, onClose, onAccept }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);

  useEffect(() => {
    const el = dialog.current;
    if (open && !el?.open) {
      setError("");
      el?.showModal();
    } else if (!open && el?.open) el.close();
  }, [open]);

  async function accept(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    setError("");
    try {
      await onAccept();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível registrar o aceite.");
    } finally {
      setSending(false);
    }
  }

  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="eula-titulo" onClose={onClose}>
      <form onSubmit={accept} className={styles.body}>
        <h2 id="eula-titulo">Aceitar a EULA do Minecraft?</h2>
        <p>
          O servidor já está instalado. Para ligar, o Minecraft pede que o dono aceite a{" "}
          <a href="https://aka.ms/MinecraftEULA" target="_blank" rel="noreferrer">
            licença de uso (EULA)
          </a>
          . O painel só aceita se você confirmar aqui.
        </p>
        <p>Ao aceitar, o painel grava o aceite neste servidor e liga ele.</p>
        {error && (
          <p className="notice notice-error" role="alert">
            <CircleAlert />
            {error}
          </p>
        )}
        <div className={styles.actions}>
          <button type="button" className="btn" onClick={onClose}>
            Agora não
          </button>
          <button type="submit" className="btn btn-primary" disabled={sending}>
            {sending ? "Ligando…" : "Aceito e quero ligar"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
