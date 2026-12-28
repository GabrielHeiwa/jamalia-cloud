"use client";

import { CircleAlert, CircleCheck, RotateCw } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { ErroAoCarregar } from "@/components/carregando";
import type { ServerState } from "@/lib/api";
import { ApiError } from "@/lib/api";
import { type Preview, previaNova, revisoes, type ServerConfig } from "@/lib/api/revisoes";
import { useResource } from "@/lib/use-resource";
import { Ferramenta } from "../ferramenta";
import { APLICADO, ConfirmarMudancas, efeitoMudou, NOMES, valor } from "../mudancas";
import styles from "../servidor.module.css";
import css from "./revisoes.module.css";

const DESATUALIZADA = new Set(["previa_desatualizada", "revisao_desatualizada"]);
const data = (iso: string) =>
  new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
type PreviaNova = NonNullable<ReturnType<typeof previaNova>>;
/** Aplicar de novo sem memória livre: diz o que fazer, e a revisão continua pendente. */
const semMemoria = (err: unknown, n: number) =>
  err instanceof ApiError && err.code === "memoria_insuficiente"
    ? new Error(
        `${err.message} A revisão ${n} continua pendente: diminua a memória de outro servidor desta máquina ou publique uma revisão com menos memória.`,
      )
    : err;
const AJUSTES = ["minecraftVersion", "paperBuild", "memoryMb", "cpuPercent", "diskMb"] as const;
const aplicando = (n: number) =>
  `Aplicando a revisão ${n} no servidor. Se ele precisar reiniciar, pode levar até 3 minutos.`;
/** O pedido que está correndo; `repetir` mantém o aviso da revisão pendente, com o botão travado. */
type Andamento = { texto: string; repetir?: boolean };
type Fim = { texto?: string; erro?: string };

/**
 * Nomes do que mudou de uma revisão para a seguinte, calculado na tela com as duas configurações.
 * A API não publica revisão sem mudança e não manda o valor das senhas: se nada visível mudou,
 * o que mudou foi uma senha.
 */
function resumo(antes: ServerConfig | undefined, depois: ServerConfig) {
  if (!antes) return "Estado do servidor ao ativar as revisões";
  const chaves = (a: object, b: object) => [...new Set([...Object.keys(a), ...Object.keys(b)])];
  const nomes = [
    ...AJUSTES.filter((key) => antes[key] !== depois[key]).map((key) => NOMES[key]),
    ...chaves(antes.properties, depois.properties).filter(
      (k) => antes.properties[k] !== depois.properties[k],
    ),
    ...[...new Set([...antes.secretKeys, ...depois.secretKeys])].filter(
      (k) => antes.secretKeys.includes(k) !== depois.secretKeys.includes(k),
    ),
    ...(JSON.stringify(antes.plugins) === JSON.stringify(depois.plugins) ? [] : ["Plugins"]),
  ];
  return nomes.join(", ") || "Senha trocada (o valor não aparece)";
}

function Revisoes({
  id,
  state,
  atualizar,
}: {
  id: string;
  state: ServerState;
  atualizar: () => Promise<unknown>;
}) {
  const r = useMemo(() => revisoes(id), [id]);
  const carregar = useCallback(async () => {
    const lista = await r.list();
    const configs = await Promise.all(lista.revisions.map((rev) => r.get(rev.number)));
    return { ...lista, configs: new Map(configs.map((rev) => [rev.number, rev.config])), state };
  }, [r, state]);
  const { data: dados, error, reload } = useResource(carregar);
  const [aberta, setAberta] = useState<number>();
  const [voltar, setVoltar] = useState<{ n: number; diff: Preview }>();
  const [repetir, setRepetir] = useState<{ mostrada: number; previa: PreviaNova }>();
  const [info, setInfo] = useState("");
  const [falha, setFalha] = useState("");
  const [andamento, setAndamento] = useState<Andamento>();
  // Depois de aplicar, publicar ou voltar, a lista na tela é a de antes até uma leitura nova dar certo:
  // nada de aviso, selo "No servidor" ou botão que dependa dela.
  const [velha, setVelha] = useState(false);
  const [lendo, setLendo] = useState(false);
  if (error && !dados) return <ErroAoCarregar error={error} onRetry={reload} />;
  if (!dados) return <span className="skeleton" aria-busy="true" />;
  const { currentRevision: atual, appliedRevision, revisions, configs } = dados;
  const vista = aberta === undefined ? undefined : configs.get(aberta);
  const pendente = appliedRevision !== atual && state !== "installing";
  const aplicandoAqui = pendente && !!andamento?.repetir;

  /** Aplica a revisão que a tela mostra; o número da mensagem é o que a API diz que aplicou. */
  async function aplicar(alvo: { revision: number; version?: string }) {
    const p = await r.apply(alvo);
    return `Revisão ${p.revision.number} aplicada. ${APLICADO[p.applied]}`;
  }

  /** Lê a lista e o topo de novo (aplicar e voltar podem reiniciar). Diz se a lista veio. */
  async function ler() {
    const [ok] = await Promise.all([reload(), atualizar()]);
    return ok;
  }

  /** Começo de toda ação que muda o servidor: a lista de agora deixa de valer e os botões travam. */
  function comecar(andando: Andamento) {
    setAndamento(andando);
    setVelha(true);
    setInfo("");
    setFalha("");
  }

  /** A mensagem só aparece com a lista nova. Se a leitura falha, a tela oferece ler de novo. */
  async function terminar({ texto = "", erro = "" }: Fim) {
    const ok = await ler();
    setVelha(!ok);
    setInfo(texto);
    setFalha(erro);
    setAndamento(undefined);
  }

  async function acao(andando: Andamento, job: () => Promise<string>) {
    comecar(andando);
    let texto = "";
    let erro = "";
    try {
      texto = await job();
    } catch (err) {
      erro = err instanceof Error ? err.message : "Não deu certo. Tente de novo.";
    }
    await terminar({ texto, erro });
  }

  /** Confirmar numa janela: a mesma trava. Se a janela continua aberta com um erro, a lista é lida de novo. */
  async function naJanela(andando: Andamento, job: () => Promise<Fim>) {
    comecar(andando);
    let fim: Fim;
    try {
      fim = await job();
    } catch (err) {
      const ok = await ler();
      setVelha(!ok);
      setAndamento(undefined);
      throw err;
    }
    await terminar(fim);
  }

  /** Só lê a lista de novo: não repete a aplicação. */
  async function lerDeNovo() {
    setLendo(true);
    const ok = await ler();
    setVelha(!ok);
    setLendo(false);
  }

  /** O botão do aviso fica travado enquanto o pedido corre: um clique duplo manda um pedido só. */
  function aplicarDeNovo() {
    return acao({ texto: aplicando(atual), repetir: true }, async () => {
      try {
        return await aplicar({ revision: atual });
      } catch (err) {
        // Outra publicação entrou ou o efeito mudou: nada foi aplicado; a janela mostra a prévia nova.
        const agora = previaNova(err);
        if (!agora) throw semMemoria(err, atual);
        setRepetir({ mostrada: atual, previa: agora });
        return "";
      }
    });
  }

  return (
    <section className={`panel ${styles.join}`}>
      <h2>Revisões</h2>
      <p className="muted">
        Cada publicação vira uma revisão. Voltar para uma revisão antiga muda só as configurações: o mundo
        fica como está.
      </p>
      {pendente && (!velha || aplicandoAqui) && (
        <div
          role={andamento ? "status" : "alert"}
          className={`notice ${andamento ? "notice-info" : "notice-error"} ${css.aviso}`}
        >
          {andamento ? <RotateCw /> : <CircleAlert />}
          <span>
            {andamento
              ? andamento.texto
              : `A revisão ${atual} foi publicada, mas ainda não chegou ao servidor.`}
          </span>
          <button
            type="button"
            className="btn"
            disabled={velha}
            aria-busy={!!andamento || undefined}
            onClick={aplicarDeNovo}
          >
            Aplicar de novo
          </button>
        </div>
      )}
      {andamento && !aplicandoAqui && (
        <div role="status" className="notice notice-info">
          <RotateCw />
          {andamento.texto}
        </div>
      )}
      {velha && !andamento && (
        <div role="status" className={`notice ${css.aviso}`}>
          <CircleAlert />
          <span>
            Não deu para ler a lista de revisões depois da mudança, então ela pode estar desatualizada.
            Atualizar só lê a lista; não repete a mudança.
          </span>
          <button
            type="button"
            className="btn"
            disabled={lendo}
            aria-busy={lendo || undefined}
            onClick={lerDeNovo}
          >
            Atualizar a lista
          </button>
        </div>
      )}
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
      <table className="table" aria-busy={velha || undefined}>
        <thead>
          <tr>
            <th>Revisão</th>
            <th>Data</th>
            <th>Autor</th>
            <th>O que mudou</th>
            <th aria-label="Ações" />
          </tr>
        </thead>
        <tbody>
          {revisions.map((rev, i) => (
            <tr key={rev.number} className={css.linha} aria-current={aberta === rev.number || undefined}>
              <td>
                <span className={css.numero}>
                  <strong>Revisão {rev.number}</strong>
                  {rev.number === appliedRevision && !velha && (
                    <span className="status status-ok">No servidor</span>
                  )}
                </span>
              </td>
              <td data-label="Data">{data(rev.createdAt)}</td>
              <td data-label="Autor">{rev.author ?? "Painel"}</td>
              <td data-label="O que mudou">
                <span className={css.mudou}>
                  {rev.restoredFrom
                    ? `Voltou para a revisão ${rev.restoredFrom}`
                    : resumo(
                        configs.get(revisions[i + 1]?.number ?? 0),
                        configs.get(rev.number) as ServerConfig,
                      )}
                  {rev.note && rev.number > 1 && <span className="muted">{rev.note}</span>}
                </span>
              </td>
              <td>
                <button type="button" className="btn" onClick={() => setAberta(rev.number)}>
                  Ver
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {vista && aberta !== undefined && (
        <div className={css.vista}>
          <div className={styles.row}>
            <h3>Revisão {aberta}</h3>
            {aberta !== atual && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={velha || lendo}
                onClick={() =>
                  r.diff(aberta).then(
                    (diff) => setVoltar({ n: aberta, diff }),
                    (err: Error) => setFalha(err.message),
                  )
                }
              >
                Voltar para esta
              </button>
            )}
          </div>
          <dl className={css.config}>
            {AJUSTES.map((key) => (
              <div key={key}>
                <dt>{NOMES[key]}</dt>
                <dd className="mono">{valor({ key }, vista[key])}</dd>
              </div>
            ))}
            {Object.entries(vista.properties).map(([key, value]) => (
              <div key={key}>
                <dt className="mono">{key}</dt>
                <dd className="mono">{value || "(vazio)"}</dd>
              </div>
            ))}
            {vista.secretKeys.map((key) => (
              <div key={key}>
                <dt className="mono">{key}</dt>
                <dd>Senha guardada</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {repetir && (
        <ConfirmarMudancas
          open
          title={`Aplicar a revisão ${repetir.previa.baseRevision}?`}
          comparison={repetir.previa}
          confirmLabel={`Aplicar a revisão ${repetir.previa.baseRevision}`}
          onClose={() => setRepetir(undefined)}
          onConfirm={() =>
            naJanela({ texto: aplicando(repetir.previa.baseRevision), repetir: true }, async () => {
              const { baseRevision, version, needs } = repetir.previa;
              let texto: string;
              try {
                texto = await aplicar({ revision: baseRevision, version });
              } catch (err) {
                const agora = previaNova(err);
                if (!agora) throw semMemoria(err, baseRevision);
                setRepetir({ mostrada: baseRevision, previa: agora });
                throw new Error(
                  `Algo mudou depois que você abriu esta janela.${efeitoMudou(needs, agora.needs)} Confira a prévia nova e confirme de novo.`,
                );
              }
              setRepetir(undefined);
              return { texto };
            })
          }
        >
          <p>
            {repetir.previa.baseRevision === repetir.mostrada
              ? `O efeito da revisão ${repetir.mostrada} mudou depois da publicação (por exemplo, o arquivo do servidor mudou na máquina).`
              : `Outra publicação entrou depois que você abriu esta página: a revisão pendente agora é a ${repetir.previa.baseRevision}, não a ${repetir.mostrada}.`}{" "}
            Nada foi aplicado. Confira o que muda em relação à revisão que está no servidor e confirme para
            aplicar.
          </p>
        </ConfirmarMudancas>
      )}
      {voltar && (
        <ConfirmarMudancas
          open
          title={`Voltar para a revisão ${voltar.n}?`}
          comparison={voltar.diff}
          confirmLabel={`Voltar para a revisão ${voltar.n}`}
          onClose={() => setVoltar(undefined)}
          onConfirm={(confirmDowngrade) =>
            naJanela(
              {
                texto: `Voltando para a revisão ${voltar.n}. Se o servidor precisar reiniciar, pode levar até 3 minutos.`,
              },
              async () => {
                const { n, diff } = voltar;
                let p: Awaited<ReturnType<typeof r.restore>>;
                try {
                  p = await r.restore(n, {
                    baseRevision: diff.baseRevision,
                    version: diff.version,
                    confirmDowngrade,
                  });
                } catch (err) {
                  // Revisão criada, mas não chegou ao servidor: a lista mostra o aviso com Aplicar de novo.
                  if (err instanceof ApiError && err.code === "revisao_nao_aplicada") {
                    setVoltar(undefined);
                    return { erro: err.message };
                  }
                  // O efeito mudou e a API mandou a prévia de agora: a janela mostra esta e pede de novo.
                  const agora = previaNova(err);
                  if (agora) {
                    setVoltar({ n, diff: agora });
                    throw new Error(
                      `Algo mudou depois que você abriu esta janela.${efeitoMudou(diff.needs, agora.needs)} Confira a prévia nova e confirme de novo.`,
                    );
                  }
                  if (!(err instanceof ApiError && DESATUALIZADA.has(err.code))) throw err;
                  // A prévia mudou (outra revisão foi criada ou aplicada): a janela fica com a nova.
                  setVoltar({ n, diff: await r.diff(n) });
                  throw new Error(
                    "Algo mudou depois que você abriu esta janela. Confira a prévia nova e confirme de novo.",
                  );
                }
                setVoltar(undefined);
                return {
                  texto: `Pronto: a revisão ${p.revision.number} usa as configurações da revisão ${voltar.n}. ${APLICADO[p.applied]}`,
                };
              },
            )
          }
        >
          <p>
            O painel cria a revisão {voltar.diff.baseRevision + 1} com as configurações da revisão {voltar.n}.
            O mundo e os arquivos do jogo não mudam, e o rascunho das Configurações continua guardado.
          </p>
        </ConfirmarMudancas>
      )}
    </section>
  );
}

export default function RevisoesPage() {
  return (
    <Ferramenta>
      {(server, atualizar) => (
        <Revisoes id={server.id} state={server.state} atualizar={atualizar} key={server.id} />
      )}
    </Ferramenta>
  );
}
