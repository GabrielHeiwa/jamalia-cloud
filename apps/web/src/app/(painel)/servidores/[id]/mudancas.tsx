"use client";

import { CircleAlert, RotateCw } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import dialogo from "@/components/confirmar-apagar.module.css";
import type { Change, Comparison, Needs, Published } from "@/lib/api/revisoes";
import { mibExato } from "@/lib/formato";

export const NOMES: Record<string, string> = {
  minecraftVersion: "Versão do Minecraft",
  paperBuild: "Build do Paper",
  memoryMb: "Memória",
  cpuPercent: "Limite de CPU",
  diskMb: "Limite de disco",
};

export function valor(c: Pick<Change, "key">, v: Change["from"]) {
  if (v === undefined) return "—";
  if (v === null) return "Padrão";
  // Exato: 1.024 e 1.025 MiB não podem aparecer iguais na prévia nem no histórico.
  if (c.key === "memoryMb") return mibExato(Number(v));
  if (c.key === "cpuPercent") return v === 0 ? "Sem limite" : `${v}% (${Number(v) / 100} núcleo)`;
  if (c.key === "diskMb") return v === 0 ? "Sem limite" : mibExato(Number(v));
  return v === "" ? "(vazio)" : String(v);
}

/** Antes e depois de cada mudança. Senha aparece só pelo nome: o valor nunca vem da API. */
export function Mudancas({ changes }: { changes: Change[] }) {
  return (
    <table className="table">
      <thead>
        <tr>
          <th>O que muda</th>
          <th>Antes</th>
          <th>Depois</th>
        </tr>
      </thead>
      <tbody>
        {changes.map((c) => {
          const senha = c.kind === "secret";
          return (
            <tr key={`${c.kind}-${c.key}`}>
              <td className={c.kind === "setting" ? undefined : "mono"}>{NOMES[c.key] ?? c.key}</td>
              <td data-label="Antes" className="mono">
                {senha ? (c.change === "added" ? "—" : "Senha guardada") : valor(c, c.from)}
              </td>
              <td data-label="Depois" className="mono">
                {senha
                  ? { added: "Senha nova", changed: "Senha trocada", removed: "Apagada" }[c.change]
                  : valor(c, c.to)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export const AVISOS: Record<Needs, string> = {
  nothing: "Nada muda no servidor.",
  live: "Os limites mudam na hora, sem desligar o servidor.",
  restart: "Se o servidor estiver ligado, ele reinicia. Quem estiver jogando sai por alguns segundos.",
  reinstall:
    "A versão muda: o servidor desliga salvando o mundo, troca de versão e liga de novo se estava ligado. O mundo não é apagado.",
};

/** Depois de um 409 com a prévia nova: se o efeito no servidor mudou, diz qual é o de agora. */
export const efeitoMudou = (antes: Needs, agora: Needs) =>
  antes === agora ? "" : ` O efeito agora é outro: ${AVISOS[agora]}`;

export const APLICADO: Record<Published["applied"], string> = {
  next_start: "Vale na próxima vez que o servidor ligar.",
  live: "Já está valendo no servidor.",
  restarted: "O servidor reiniciou com as mudanças.",
  reinstalling: "O servidor está trocando de versão. Acompanhe o estado no topo.",
};

type Props = {
  open: boolean;
  title: string;
  comparison: Comparison;
  children: ReactNode;
  confirmLabel: string;
  withNote?: boolean;
  /** Quando há texto, a prévia pode estar velha: o botão de confirmar fica desativado e o texto explica. */
  travado?: string;
  onClose: () => void;
  onConfirm: (confirmDowngrade: boolean, note: string) => Promise<void>;
};

/** Diálogo de Publicar e de Voltar: diferenças, o que acontece com o servidor e o botão de confirmar. */
export function ConfirmarMudancas({
  open,
  title,
  comparison,
  children,
  confirmLabel,
  withNote,
  travado,
  ...on
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [downgrade, setDowngrade] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  // Com reinício, a API só responde depois que o servidor ligou de novo (até uns 3 minutos).
  const demora = sending && comparison.needs === "restart";
  // Prévia nova (ex.: depois de um 409) pede a confirmação de novo, inclusive a da versão antiga.
  // biome-ignore lint/correctness/useExhaustiveDependencies: zera quando a prévia muda.
  useEffect(() => setDowngrade(false), [comparison]);
  useEffect(() => {
    const el = dialog.current;
    if (open && !el?.open) {
      setDowngrade(false);
      setNote("");
      setError("");
      el?.showModal();
    } else if (!open && el?.open) el.close();
  }, [open]);

  async function confirm(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    setError("");
    try {
      await on.onConfirm(downgrade, note.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não deu certo. Tente de novo.");
    } finally {
      setSending(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className={`${dialogo.dialog} ${dialogo.wide}`}
      aria-labelledby="mudancas-titulo"
      onClose={on.onClose}
      // Esc também não fecha no meio do envio: a API já está aplicando e não tem como cancelar.
      onCancel={(e) => sending && e.preventDefault()}
    >
      <form onSubmit={confirm} className={dialogo.body}>
        <h2 id="mudancas-titulo">{title}</h2>
        {children}
        <Mudancas changes={comparison.changes} />
        <div className="notice notice-info">
          <RotateCw />
          <span className={dialogo.efeito}>
            {[AVISOS[comparison.needs], ...comparison.reasons].map((texto) => (
              <span key={texto}>{texto}</span>
            ))}
          </span>
        </div>
        {comparison.downgrade && (
          <label className="check">
            <input type="checkbox" checked={downgrade} onChange={(e) => setDowngrade(e.target.checked)} />
            <span>Entendo que voltar para uma versão mais antiga do Minecraft pode estragar o mundo.</span>
          </label>
        )}
        {withNote && (
          <div className="field">
            <label htmlFor="mudancas-nota">Nota (opcional)</label>
            <input
              id="mudancas-nota"
              className="input"
              maxLength={200}
              value={note}
              placeholder="Ex.: mais memória para o fim de semana"
              onChange={(e) => setNote(e.target.value)}
            />
            <span className="hint">Aparece no histórico de revisões.</span>
          </div>
        )}
        {/* Um aviso só: com reinício, diz também quanto pode demorar. */}
        {sending && (
          <p className="notice notice-info" role="status">
            <RotateCw />
            <span className={dialogo.efeito}>
              {demora && (
                <span>
                  Aplicando. Se o servidor estiver ligado, o painel espera ele reiniciar e ligar com as
                  mudanças: pode levar até 3 minutos.
                </span>
              )}
              <span>
                Não dá para cancelar no meio: a mudança já está sendo aplicada e o resultado aparece nesta
                tela quando terminar.
              </span>
            </span>
          </p>
        )}
        {travado && !sending && (
          <p className="notice" role="status">
            <CircleAlert />
            {travado}
          </p>
        )}
        {error && (
          <p className="notice notice-error" role="alert">
            <CircleAlert />
            {error}
          </p>
        )}
        <div className={dialogo.actions}>
          <button type="button" className="btn" onClick={on.onClose} disabled={sending}>
            Cancelar
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={
              sending || !!travado || !comparison.changes.length || (comparison.downgrade && !downgrade)
            }
          >
            {sending ? (demora ? "Aplicando…" : "Aguarde…") : confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}
