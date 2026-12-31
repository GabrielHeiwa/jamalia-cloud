"use client";

import { CircleAlert, CircleCheck, RotateCw } from "lucide-react";
import Link from "next/link";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ErroAoCarregar } from "@/components/carregando";
import { ConfirmarNome } from "@/components/confirmar-nome";
import type { ServerState } from "@/lib/api";
import { ApiError } from "@/lib/api";
import { type Backup, backups } from "@/lib/api/backups";
import { type Preview, previaNova, revisoes, type ServerConfig } from "@/lib/api/revisoes";
import { tamanho } from "@/lib/formato";
import { useResource } from "@/lib/use-resource";
import { qual, tipo } from "../backups/rotulos";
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
  name,
  state,
  atualizar,
}: {
  id: string;
  name: string;
  state: ServerState;
  atualizar: () => Promise<unknown>;
}) {
  const r = useMemo(() => revisoes(id), [id]);
  // E2-05: depois de voltar, os backups prontos da revisão de destino; o dono escolhe um ou deixa o mundo.
  const [trocar, setTrocar] = useState<{ n: number; opcoes: Backup[] }>();
  const [escolhido, setEscolhido] = useState("");
  const [restaurando, setRestaurando] = useState<Backup>();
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
  const [aplicando, setAplicando] = useState(false);
  // Depois de aplicar ou voltar, a lista na tela é a de antes até uma leitura nova dar certo: nada de
  // aviso, selo "No servidor" ou botão que dependa dela.
  const [lista, setLista] = useState<"ok" | "lendo" | "falhou">("ok");
  const velha = lista !== "ok";
  // Cada ação ganha um número: só a mais nova muda a mensagem.
  const vezAcao = useRef(0);
  // Cada leitura também: a lista só fica em dia quando a leitura mais nova termina. Uma leitura antiga
  // que chega antes dela (por exemplo, a de depois de um 409) não destrava o aviso nem Aplicar de novo.
  const vezLeitura = useRef(0);
  // Ver abre a configuração logo abaixo da linha e a página rola só o necessário, só ao abrir: a
  // atualização a cada 5 s não rola nada. A área útil vai da barra do topo (que fica presa na tela) até
  // o fim da janela. Em ordem de preferência:
  // 1. linha e configuração cabem: as duas inteiras à vista (mexe só se alguma parte estiver fora);
  // 2. cabem a linha e o título da configuração: a linha vai para logo abaixo da barra;
  // 3. nem a linha e o título cabem juntos (resumo com muitos nomes): Fechar vai para logo abaixo
  //    da barra, com o título também à vista;
  // 4. nem Fechar e título cabem juntos: só o título vai para logo abaixo da barra (Fechar fica acima).
  const detalhe = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (aberta === undefined) return;
    const caixa = detalhe.current;
    const linha = caixa?.closest("tr")?.previousElementSibling;
    const titulo = caixa?.firstElementChild;
    const fechar = linha?.querySelector("button[aria-expanded='true']");
    if (!caixa || !(linha instanceof HTMLElement) || !titulo || !fechar) return;
    const topo = Number.parseFloat(getComputedStyle(linha).scrollMarginTop);
    const util = window.innerHeight - Number.parseFloat(getComputedStyle(caixa).scrollMarginBottom) - topo;
    const l = linha.getBoundingClientRect();
    const c = caixa.getBoundingClientRect();
    const t = titulo.getBoundingClientRect();
    const f = fechar.getBoundingClientRect();
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    if (c.bottom - l.top <= util) {
      if (l.top < topo) linha.scrollIntoView({ block: "start", behavior });
      else if (c.bottom > topo + util) caixa.scrollIntoView({ block: "nearest", behavior });
    } else if (t.bottom - l.top <= util) linha.scrollIntoView({ block: "start", behavior });
    else if (t.bottom - f.top <= util) fechar.scrollIntoView({ block: "start", behavior });
    else titulo.scrollIntoView({ block: "start", behavior });
  }, [aberta]);
  if (error && !dados) return <ErroAoCarregar error={error} onRetry={reload} />;
  if (!dados) return <span className="skeleton" aria-busy="true" />;
  const { currentRevision: atual, appliedRevision, revisions, configs } = dados;
  const vista = aberta === undefined ? undefined : configs.get(aberta);

  /** Aplica a revisão que a tela mostra; o número da mensagem é o que a API diz que aplicou. */
  async function aplicar(alvo: { revision: number; version?: string }) {
    const p = await r.apply(alvo);
    return `Revisão ${p.revision.number} aplicada. ${APLICADO[p.applied]}`;
  }

  async function acao(job: () => Promise<string>) {
    const minha = ++vezAcao.current;
    setInfo("");
    setFalha("");
    setRestaurando(undefined);
    let texto = "";
    let erro = "";
    try {
      texto = await job();
    } catch (err) {
      erro = err instanceof Error ? err.message : "Não deu certo. Tente de novo.";
    }
    // Voltar e aplicar podem reiniciar o servidor: o topo mostra o estado de agora. A mensagem só
    // aparece com a lista nova, para a tela não mostrar o sucesso junto com o aviso de pendência.
    await ler();
    if (minha !== vezAcao.current) return;
    setInfo(texto);
    setFalha(erro);
  }

  /** Lê a lista e o topo de novo. Se a leitura falha, a tela só oferece ler de novo, sem repetir nada. */
  async function ler() {
    const minha = ++vezLeitura.current;
    setLista("lendo");
    const [ok] = await Promise.all([reload(), atualizar()]);
    if (minha === vezLeitura.current) setLista(ok ? "ok" : "falhou");
  }

  /** O botão do aviso fica travado enquanto o pedido corre: um clique duplo manda um pedido só. */
  async function aplicarDeNovo() {
    setAplicando(true);
    try {
      await acao(async () => {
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
    } finally {
      setAplicando(false);
    }
  }

  return (
    <section className={`panel ${styles.join}`}>
      <h2>Revisões</h2>
      <p className="muted">
        Cada publicação vira uma revisão. Voltar para uma revisão antiga muda só as configurações: o mundo
        fica como está.
      </p>
      {appliedRevision !== atual && state !== "installing" && (aplicando || !velha) && (
        <div
          role={aplicando ? "status" : "alert"}
          className={`notice ${aplicando ? "notice-info" : "notice-error"} ${css.aviso}`}
        >
          {aplicando ? <RotateCw /> : <CircleAlert />}
          <span>
            {aplicando
              ? `Aplicando a revisão ${atual} no servidor. Se ele precisar reiniciar, pode levar até 3 minutos.`
              : `A revisão ${atual} foi publicada, mas ainda não chegou ao servidor.`}
          </span>
          <button
            type="button"
            className="btn"
            disabled={aplicando || velha}
            aria-busy={aplicando || undefined}
            onClick={aplicarDeNovo}
          >
            Aplicar de novo
          </button>
        </div>
      )}
      {velha && !aplicando && (
        <div role="status" className={`notice ${css.aviso}`}>
          {lista === "lendo" ? <RotateCw /> : <CircleAlert />}
          <span>
            {lista === "lendo"
              ? "Atualizando a lista de revisões."
              : "Não deu para ler a lista de revisões depois da mudança, então ela pode estar desatualizada. Atualizar só lê a lista; não repete a mudança."}
          </span>
          {lista === "falhou" && (
            <button type="button" className="btn" onClick={ler}>
              Atualizar a lista
            </button>
          )}
        </div>
      )}
      {info && (
        <p role="status" className="notice notice-info">
          <CircleCheck />
          {info}
        </p>
      )}
      {trocar && (
        <ConfirmarNome
          title="Restaurar também um backup?"
          name={name}
          confirmLabel="Restaurar o backup"
          busyLabel="Restaurando…"
          cancelLabel="Agora não"
          inline
          onClose={() => setTrocar(undefined)}
          onConfirm={async (typed) => {
            const x = trocar.opcoes.find((b) => b.id === escolhido);
            if (!x) return;
            await backups(id).restore(x.id, typed);
            setTrocar(undefined);
            setInfo("");
            setRestaurando(x);
            await atualizar();
          }}
        >
          <p>
            As configurações já são as da revisão {trocar.n}, mas o mundo continua o de agora (ele ficou
            guardado no backup Antes de voltar). Para o mundo voltar também, escolha um backup da revisão{" "}
            {trocar.n}: o que foi criado depois dele some, e o servidor desliga e fica desligado no fim.
          </p>
          <fieldset className={css.grupo}>
            <legend className="label">Backups da revisão {trocar.n}</legend>
            <div className={css.backups}>
              {trocar.opcoes.map((b) => (
                <label key={b.id} className={css.backup}>
                  <input
                    type="radio"
                    name="backup"
                    value={b.id}
                    checked={escolhido === b.id}
                    onChange={() => setEscolhido(b.id)}
                  />
                  <span className={css.mudou}>
                    <strong>{data(b.createdAt)}</strong>
                    <span className="muted">
                      {tipo(b)}
                      {b.sizeBytes != null && ` · ${tamanho(b.sizeBytes)}`}
                      {b.note && ` · ${b.note}`}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        </ConfirmarNome>
      )}
      {restaurando && (
        <div role="status" className={`notice notice-info ${css.aviso}`}>
          <RotateCw />
          <span>
            Restaurando {qual(restaurando)}. O servidor desliga antes e fica desligado no fim; a aba Backups
            mostra quando terminar.
          </span>
          <Link className="btn" href={`/servidores/${encodeURIComponent(id)}/backups`}>
            Abrir Backups
          </Link>
        </div>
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
            <th>Revisão</th>
            <th>Data</th>
            <th>Autor</th>
            <th>O que mudou</th>
            <th aria-label="Ações" />
          </tr>
        </thead>
        <tbody>
          {revisions.map((rev, i) => (
            <Fragment key={rev.number}>
              <tr className={css.linha} aria-current={aberta === rev.number || undefined}>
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
                <td className={css.acoes}>
                  {/* O botão já tem a largura de "Fechar": abrir não alarga a coluna nem a página. */}
                  <button
                    type="button"
                    className={`btn ${css.alternar}`}
                    aria-expanded={aberta === rev.number}
                    aria-controls={aberta === rev.number ? `revisao-${rev.number}` : undefined}
                    onClick={() => setAberta(aberta === rev.number ? undefined : rev.number)}
                  >
                    <span>{aberta === rev.number ? "Fechar" : "Ver"}</span>
                    <span aria-hidden="true">Fechar</span>
                  </button>
                </td>
              </tr>
              {aberta === rev.number && vista && (
                <tr className={css.detalhe}>
                  <td colSpan={5}>
                    <div id={`revisao-${aberta}`} ref={detalhe} className={css.vista}>
                      <div className={styles.row}>
                        <h3>Revisão {aberta}</h3>
                        {aberta !== atual && (
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={velha}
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
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      {repetir && (
        <ConfirmarMudancas
          open
          title={`Aplicar a revisão ${repetir.previa.baseRevision}?`}
          comparison={repetir.previa}
          confirmLabel={`Aplicar a revisão ${repetir.previa.baseRevision}`}
          onClose={() => setRepetir(undefined)}
          onConfirm={async () => {
            const { baseRevision, version, needs } = repetir.previa;
            let texto: string;
            try {
              texto = await aplicar({ revision: baseRevision, version });
            } catch (err) {
              const agora = previaNova(err);
              if (!agora) throw semMemoria(err, baseRevision);
              setRepetir({ mostrada: baseRevision, previa: agora });
              await reload();
              throw new Error(
                `Algo mudou depois que você abriu esta janela.${efeitoMudou(needs, agora.needs)} Confira a prévia nova e confirme de novo.`,
              );
            }
            setRepetir(undefined);
            setAplicando(true);
            await acao(async () => texto);
            setAplicando(false);
          }}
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
          onConfirm={async (confirmDowngrade) => {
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
                return acao(() => Promise.reject(err));
              }
              // O efeito mudou e a API mandou a prévia de agora: a janela mostra esta e pede de novo.
              const agora = previaNova(err);
              if (agora) {
                setVoltar({ n, diff: agora });
                await reload();
                throw new Error(
                  `Algo mudou depois que você abriu esta janela.${efeitoMudou(diff.needs, agora.needs)} Confira a prévia nova e confirme de novo.`,
                );
              }
              if (!(err instanceof ApiError && DESATUALIZADA.has(err.code))) throw err;
              // A prévia mudou (outra revisão foi criada ou aplicada): a janela fica com a nova.
              setVoltar({ n, diff: await r.diff(n) });
              await reload();
              throw new Error(
                "Algo mudou depois que você abriu esta janela. Confira a prévia nova e confirme de novo.",
              );
            }
            setVoltar(undefined);
            await acao(
              async () =>
                `Pronto: a revisão ${p.revision.number} usa as configurações da revisão ${voltar.n}. ${APLICADO[p.applied]}`,
            );
            // Com backups da revisão de destino, a tela pergunta se o mundo volta também (E2-05).
            const opcoes = p.backups ?? [];
            if (opcoes.length) {
              setEscolhido(opcoes[0]?.id ?? "");
              setTrocar({ n, opcoes });
            }
          }}
        >
          <p>
            O painel cria a revisão {voltar.diff.baseRevision + 1} com as configurações da revisão {voltar.n}.
            O mundo e os arquivos do jogo não mudam, e o rascunho das Configurações continua guardado. Antes,
            o painel guarda um backup do mundo de agora.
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
        <Revisoes
          id={server.id}
          name={server.name}
          state={server.state}
          atualizar={atualizar}
          key={server.id}
        />
      )}
    </Ferramenta>
  );
}
