"use client";

import { ArchiveRestore, CircleAlert, CircleCheck, DatabaseBackup, Trash2 } from "lucide-react";
import Link from "next/link";
import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { ErroAoCarregar } from "@/components/carregando";
import { ConfirmarNome } from "@/components/confirmar-nome";
import { ApiError, api, type Server } from "@/lib/api";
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

/** "o backup de 20/12/2026, 01:05 (revisão 3)": como as janelas e os avisos chamam um backup. */
const qual = (x: Backup) => `o backup de ${data(x.createdAt)}${x.revision ? ` (revisão ${x.revision})` : ""}`;

function Backups({ server, atualizar }: { server: Server; atualizar: () => Promise<unknown> }) {
  const { id } = server;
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
  const [pedido, setPedido] = useState<{ acao: "restaurar" | "apagar"; x: Backup }>();
  // Restauração que a tela acompanha: quando a lista disser que acabou, a tela avisa e oferece ligar.
  const [acompanhar, setAcompanhar] = useState<Backup>();
  const [ligar, setLigar] = useState(false);
  // 409 `versao_diferente`: o backup é de outra versão do jogo; a tela sugere voltar para a revisão dele.
  const [outra, setOutra] = useState<number>();

  // A restauração pedida em outra tela (a volta de revisão, por exemplo) também ganha o aviso do fim.
  useEffect(() => {
    if (acompanhar || !dados?.restoring) return;
    setAcompanhar(dados.backups.find((x) => x.id === dados.restoring));
  }, [acompanhar, dados]);

  useEffect(() => {
    if (!acompanhar || !dados || dados.restoring === acompanhar.id) return;
    const fim = dados.backups.find((x) => x.id === acompanhar.id)?.lastRestore?.status;
    if (fim === "restoring") return;
    setAcompanhar(undefined);
    void atualizar();
    if (fim === "done") {
      setInfo(`Pronto: o mundo voltou a ser o d${qual(acompanhar)}. O servidor ficou desligado.`);
      setLigar(true);
    } else setFalha(`A restauração d${qual(acompanhar)} não terminou. Confira o servidor antes de ligar.`);
  }, [acompanhar, dados, atualizar]);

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

  /** Restaurar ou apagar, depois de o dono digitar o nome do servidor (G-06). */
  async function confirmar(typed: string) {
    if (!pedido) return;
    const { acao, x } = pedido;
    try {
      if (acao === "apagar") await b.remove(x.id, typed);
      else await b.restore(x.id, typed);
    } catch (err) {
      if (!(err instanceof ApiError && err.code === "versao_diferente")) throw err;
      setPedido(undefined);
      setInfo("");
      setFalha(err.message);
      setOutra((err.body as { revision?: number | null } | undefined)?.revision ?? undefined);
      return;
    }
    setPedido(undefined);
    setFalha("");
    setOutra(undefined);
    setLigar(false);
    setInfo(
      acao === "apagar"
        ? `Pronto: ${qual(x)} foi apagado.`
        : `Restaurando ${qual(x)}. Se o servidor estiver ligado, ele desliga antes. Isso pode levar alguns minutos.`,
    );
    await Promise.all([reload(), atualizar()]);
    if (acao === "restaurar") setAcompanhar(x);
  }

  async function ligarAgora() {
    setLigar(false);
    try {
      await api.power(id, "start");
      setInfo("Ligando o servidor.");
    } catch (err) {
      setFalha(err instanceof Error ? err.message : "Não deu para ligar. Tente de novo.");
    }
    await atualizar();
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
            onChange={(e) => setNota(e.target.value)}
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
        <div role="status" className={`notice notice-info ${css.aviso}`}>
          <CircleCheck />
          <span>{info}</span>
          {ligar && server.state === "offline" && (
            <button type="button" className="btn" onClick={ligarAgora}>
              Ligar o servidor
            </button>
          )}
        </div>
      )}
      {falha && (
        <div role="alert" className={`notice notice-error ${css.aviso}`}>
          <CircleAlert />
          <span>{falha}</span>
          {outra && (
            <Link className="btn" href={`/servidores/${encodeURIComponent(id)}/revisoes`}>
              Abrir Revisões
            </Link>
          )}
        </div>
      )}
      <table className="table">
        <thead>
          <tr>
            <th>Feito em</th>
            <th>Revisão</th>
            <th>Tipo</th>
            <th>Tamanho</th>
            <th>Estado</th>
            <th aria-label="Ações" />
          </tr>
        </thead>
        <tbody>
          {dados.backups.length === 0 && (
            <tr>
              <td colSpan={6} className="muted">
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
              <td>
                <div className={css.acoes}>
                  {x.status === "ready" && (
                    <button
                      type="button"
                      className="btn"
                      disabled={!!dados.restoring}
                      onClick={() => setPedido({ acao: "restaurar", x })}
                    >
                      <ArchiveRestore />
                      Restaurar
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-quiet-danger"
                    disabled={x.status === "creating" || dados.restoring === x.id}
                    onClick={() => setPedido({ acao: "apagar", x })}
                  >
                    <Trash2 />
                    Apagar
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {pedido && (
        <ConfirmarNome
          key={`${pedido.acao}-${pedido.x.id}`}
          title={pedido.acao === "apagar" ? "Apagar este backup?" : "Restaurar este backup?"}
          name={server.name}
          danger={pedido.acao === "apagar"}
          confirmLabel={pedido.acao === "apagar" ? "Apagar o backup" : "Restaurar o backup"}
          busyLabel={pedido.acao === "apagar" ? "Apagando…" : "Restaurando…"}
          onClose={() => setPedido(undefined)}
          onConfirm={confirmar}
        >
          <p>
            {pedido.acao === "apagar"
              ? `O arquivo d${qual(pedido.x)} sai da máquina e da lista. Não dá para desfazer.`
              : `O mundo e os arquivos do servidor voltam a ser os d${qual(pedido.x)}: o que foi criado depois some. Se o servidor estiver ligado, ele desliga antes e fica desligado no fim. As configurações continuam as da revisão que está no servidor.`}
          </p>
        </ConfirmarNome>
      )}
    </section>
  );
}

export default function BackupsPage() {
  return (
    <Ferramenta>
      {(server, atualizar) => <Backups server={server} atualizar={atualizar} key={server.id} />}
    </Ferramenta>
  );
}
