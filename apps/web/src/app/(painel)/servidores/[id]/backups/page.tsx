"use client";

import { CircleAlert, CircleCheck, DatabaseBackup } from "lucide-react";
import { type FormEvent, useCallback, useMemo, useState } from "react";
import { ErroAoCarregar } from "@/components/carregando";
import { type Backup, backups } from "@/lib/api/backups";
import { tamanho } from "@/lib/formato";
import { useResource } from "@/lib/use-resource";
import { Ferramenta } from "../ferramenta";
import styles from "../servidor.module.css";
import css from "./backups.module.css";

const data = (iso: string) =>
  new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

/** O diário que abre a semana conta também entre os semanais (E2-07). */
const tipo = (b: Backup) =>
  b.kind === "daily"
    ? b.weekly
      ? "Diário e semanal"
      : "Diário"
    : { publish: "Antes de publicar", before_revert: "Antes de voltar", manual: "Manual" }[b.kind];

const FALHA: Record<NonNullable<Backup["failure"]>, string> = {
  gravacao_nao_pausada: "O jogo não pausou a gravação do mundo a tempo.",
  maquina_indisponivel: "A máquina não respondeu.",
  copia_falhou: "A cópia falhou na máquina.",
  sem_resposta: "A máquina não avisou o fim da cópia em 60 minutos.",
};

function Estado({ b, restaurando }: { b: Backup; restaurando: boolean }) {
  const [texto, tom] = restaurando
    ? ["Restaurando", "status-busy"]
    : {
        creating: ["Copiando", "status-busy"],
        ready: ["Pronto", "status-ok"],
        failed: ["Falhou", "status-bad"],
      }[b.status];
  return (
    <span className={css.celula}>
      <span className={`status ${tom}`}>{texto}</span>
      {b.failure && <span className="muted">{FALHA[b.failure]}</span>}
    </span>
  );
}

function Backups({ id }: { id: string }) {
  const b = useMemo(() => backups(id), [id]);
  const [rapido, setRapido] = useState(false);
  // Enquanto uma cópia ou restauração corre, a lista é lida a cada 3 s; senão, a cada 30 s.
  const {
    data: dados,
    error,
    reload,
  } = useResource(
    useCallback(async () => {
      const lista = await b.list();
      setRapido(!!lista.restoring || lista.backups.some((x) => x.status === "creating"));
      return lista;
    }, [b]),
    rapido ? 3000 : 30_000,
  );
  const [nota, setNota] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [info, setInfo] = useState("");
  const [falha, setFalha] = useState("");

  if (error && !dados) return <ErroAoCarregar error={error} onRetry={reload} />;
  if (!dados) return <span className="skeleton" aria-busy="true" />;
  const { retention: r } = dados;
  const copiando = dados.backups.some((x) => x.status === "creating");

  async function criar(event: FormEvent) {
    event.preventDefault();
    setEnviando(true);
    setInfo("");
    setFalha("");
    try {
      await b.create(nota.trim() || undefined);
      setNota("");
      setInfo(
        "O backup começou. Ele fica como Copiando até a máquina terminar. Com o servidor ligado, o jogo só para de gravar o mundo durante a cópia.",
      );
    } catch (err) {
      setFalha(err instanceof Error ? err.message : "Não deu para começar o backup. Tente de novo.");
    } finally {
      await reload();
      setEnviando(false);
    }
  }

  return (
    <section className={`panel ${styles.join}`}>
      <h2>Backups</h2>
      <div className={css.texto}>
        <p className="muted">
          O backup guarda o mundo e os arquivos do servidor, fora das revisões, na pasta{" "}
          <span className="mono">{dados.directory}</span> da máquina. Cada um leva a revisão que estava no
          servidor na hora.
        </p>
        <p className="muted">
          O painel faz um por dia às {dados.dailyHour}h (no relógio da API) e um antes de cada publicação e de
          cada volta de revisão. Ficam os {r.daily} diários, os {r.weekly} semanais, os {r.publish} de antes
          de publicar e os {r.before_revert} de antes de voltar mais novos. O manual só sai quando você
          apagar.
        </p>
      </div>
      <form className={css.criar} onSubmit={criar}>
        <div className="field">
          <label htmlFor="backup-nota">Nota (opcional)</label>
          <input
            id="backup-nota"
            className="input"
            value={nota}
            maxLength={200}
            onChange={(e) => setNota(e.target.value.replace(/[\r\n]/g, " "))}
            placeholder="Ex.: antes de instalar o plugin novo"
          />
        </div>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={enviando || copiando || !!dados.restoring}
        >
          <DatabaseBackup />
          {enviando || copiando ? "Fazendo backup…" : "Fazer backup agora"}
        </button>
      </form>
      {info && (
        <p role="status" className="notice notice-info">
          <CircleCheck />
          {info}
        </p>
      )}
      {falha && (
        <p role="alert" className="notice notice-error">
          <CircleAlert />
          {falha}
        </p>
      )}
      <table className="table">
        <thead>
          <tr>
            <th>Feito em</th>
            <th>Revisão</th>
            <th>Tipo</th>
            <th>Tamanho</th>
            <th>Estado</th>
          </tr>
        </thead>
        <tbody>
          {dados.backups.length === 0 && (
            <tr>
              <td colSpan={5} className="muted">
                Ainda não há backups. O primeiro diário sai às {dados.dailyHour}h, ou faça um agora.
              </td>
            </tr>
          )}
          {dados.backups.map((x) => (
            <tr key={x.id} data-testid="backup">
              <td>
                <span className={css.celula}>
                  <strong>{data(x.createdAt)}</strong>
                  {x.note && <span className="muted">{x.note}</span>}
                </span>
              </td>
              <td data-label="Revisão">
                <span className={css.celula}>
                  {x.revision ? `Revisão ${x.revision}` : "Sem revisão"}
                  <span className="muted">Minecraft {x.minecraftVersion}</span>
                </span>
              </td>
              <td data-label="Tipo">{tipo(x)}</td>
              <td data-label="Tamanho" className="num">
                {x.sizeBytes == null ? "—" : tamanho(x.sizeBytes)}
              </td>
              <td data-label="Estado">
                <Estado b={x} restaurando={dados.restoring === x.id} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export default function BackupsPage() {
  return <Ferramenta>{(server) => <Backups id={server.id} key={server.id} />}</Ferramenta>;
}
