"use client";

import { CircleAlert, CircleCheck, FilePen, Plus, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useMemo, useRef, useState } from "react";
import { ErroAoCarregar } from "@/components/carregando";
import { ApiError, api, type MinecraftVersion } from "@/lib/api";
import { type Draft, type DraftInput, ehSenha, type Preview, previaNova, revisoes } from "@/lib/api/revisoes";
import { haQuanto, mibExato } from "@/lib/formato";
import { useResource } from "@/lib/use-resource";
import { Ferramenta } from "../ferramenta";
import { APLICADO, ConfirmarMudancas, efeitoMudou } from "../mudancas";
import styles from "../servidor.module.css";
import css from "./configuracoes.module.css";

const DESATUALIZADA = new Set(["previa_desatualizada", "revisao_desatualizada"]);
const MEMORIAS = [1024, 2048, 3072, 4096, 6144, 8192, 12288, 16384];
type Linha = { id: number; key: string; value: string; guardada: boolean };
let proximo = 0;
// CPU e disco vão como a API guarda (inteiros, em % e MiB), sem arredondar nem limitar além dela.
const numero = (valor: string) => (valor.trim() === "" ? null : Number(valor));
const texto = (valor: number | null) => (valor === null ? "" : String(valor));

/** O formulário começa da configuração do rascunho (ou da revisão atual, sem rascunho). */
function Formulario({
  draft,
  versions,
  onSave,
}: {
  draft: Draft;
  versions: MinecraftVersion[];
  onSave: (body: DraftInput) => Promise<void>;
}) {
  const c = draft.config;
  const [version, setVersion] = useState(c.minecraftVersion);
  const [memory, setMemory] = useState(c.memoryMb);
  const [cpu, setCpu] = useState(texto(c.cpuPercent));
  const [disk, setDisk] = useState(texto(c.diskMb));
  const [linhas, setLinhas] = useState<Linha[]>(() => [
    ...Object.entries(c.properties).map(([key, value]) => ({ id: proximo++, key, value, guardada: false })),
    ...c.secretKeys.map((key) => ({ id: proximo++, key, value: "", guardada: true })),
  ]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const body = montar(version, memory, cpu, disk, linhas, c.secretKeys);
  // No primeiro desenho, o corpo é o da configuração que chegou.
  const [original] = useState(() => JSON.stringify(body));
  const dirty = JSON.stringify(body) !== original;
  const opcoes = (lista: (string | number)[], atual: string | number) =>
    lista.includes(atual) ? lista : [atual, ...lista];
  const mudar = (id: number, campo: Partial<Linha>) =>
    setLinhas((rows) => rows.map((row) => (row.id === id ? { ...row, ...campo } : row)));
  // Se o nome deixa de ser (ou passa a ser) de senha, o campo troca de tipo: o valor sai antes de aparecer.
  const renomear = (row: Linha, key: string) =>
    mudar(row.id, { key, value: ehSenha(key) === ehSenha(row.key) ? row.value : "" });
  const chaves = linhas.map((row) => row.key.trim()).filter(Boolean);
  const repetida = chaves.find((key, i) => chaves.indexOf(key) !== i);

  return (
    <form
      className={css.form}
      onSubmit={async (e) => {
        e.preventDefault();
        setSending(true);
        setError("");
        try {
          await onSave(body);
        } catch (err) {
          setError(err instanceof Error ? err.message : "Não foi possível salvar.");
          setSending(false);
        }
      }}
    >
      <div className={css.grid}>
        <div className="field">
          <label htmlFor="versao">Versão do Minecraft</label>
          <select id="versao" className="input" value={version} onChange={(e) => setVersion(e.target.value)}>
            {opcoes(
              versions.map((v) => v.version),
              c.minecraftVersion,
            ).map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="memoria">Memória</label>
          <select
            id="memoria"
            className="input"
            value={memory}
            onChange={(e) => setMemory(Number(e.target.value))}
          >
            {opcoes(MEMORIAS, c.memoryMb).map((mb) => (
              <option key={mb} value={mb}>
                {mibExato(Number(mb))}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="cpu">Limite de CPU, em % (opcional)</label>
          <input
            id="cpu"
            className="input mono"
            type="number"
            min={0}
            step={1}
            value={cpu}
            onChange={(e) => setCpu(e.target.value)}
          />
          <span className="hint">100 = 1 núcleo, 0 = sem limite. Vazio usa o padrão.</span>
        </div>
        <div className="field">
          <label htmlFor="disco">Limite de disco, em MiB (opcional)</label>
          <input
            id="disco"
            className="input mono"
            type="number"
            min={0}
            step={1}
            value={disk}
            onChange={(e) => setDisk(e.target.value)}
          />
          <span className="hint">1 GB = 1024 MiB, 0 = sem limite. Vazio usa o padrão.</span>
        </div>
      </div>

      <fieldset className={css.props}>
        <legend className="label">server.properties</legend>
        <p className="hint muted">
          Porta, endereço e lista de jogadores ficam com o painel. Senhas nunca aparecem: digite só para
          trocar.
        </p>
        {linhas.map((row) => {
          const senha = row.guardada || ehSenha(row.key);
          return (
            <div key={row.id} className={css.prop}>
              <input
                className="input mono"
                aria-label="Chave"
                value={row.key}
                readOnly={row.guardada}
                placeholder="nome-da-chave"
                aria-invalid={row.key.trim() === repetida || undefined}
                onChange={(e) => renomear(row, e.target.value)}
              />
              <input
                className="input mono"
                aria-label={`Valor de ${row.key || "nova chave"}`}
                type={senha ? "password" : "text"}
                autoComplete="new-password"
                value={row.value}
                placeholder={row.guardada ? "Senha guardada" : ""}
                onChange={(e) => mudar(row.id, { value: e.target.value })}
              />
              <button
                type="button"
                className="btn"
                aria-label={`Remover ${row.key || "nova chave"}`}
                onClick={() => setLinhas((rows) => rows.filter((r) => r.id !== row.id))}
              >
                <X />
              </button>
            </div>
          );
        })}
        <button
          type="button"
          className={`btn ${css.add}`}
          onClick={() =>
            setLinhas((rows) => [...rows, { id: proximo++, key: "", value: "", guardada: false }])
          }
        >
          <Plus />
          Adicionar chave
        </button>
      </fieldset>
      {(repetida || error) && (
        <p className="notice notice-error" role="alert">
          <CircleAlert />
          {repetida ? `A chave ${repetida} aparece duas vezes. Deixe só uma linha com ela.` : error}
        </p>
      )}
      <div className={css.actions}>
        <button
          type="submit"
          className={dirty ? "btn btn-primary" : "btn"}
          disabled={!dirty || sending || !!repetida}
        >
          {sending ? "Salvando…" : "Salvar rascunho"}
        </button>
        <span className="hint muted">{dirty ? "Salvar não muda o servidor." : "Nada novo para salvar."}</span>
      </div>
    </form>
  );
}

function montar(
  minecraftVersion: string,
  memoryMb: number,
  cpu: string,
  disk: string,
  linhas: Linha[],
  guardadas: string[],
): DraftInput {
  const validas = linhas.filter((row) => row.key.trim());
  const secrets: Record<string, string | null> = {};
  for (const key of guardadas)
    if (!validas.some((row) => row.guardada && row.key === key)) secrets[key] = null;
  const properties: Record<string, string> = {};
  for (const row of validas) {
    const key = row.key.trim();
    if (!row.guardada && !ehSenha(key)) properties[key] = row.value;
    else if (row.value) secrets[key] = row.value;
  }
  return {
    minecraftVersion,
    memoryMb,
    cpuPercent: numero(cpu),
    diskMb: numero(disk),
    properties,
    secrets,
  };
}

function Configuracoes({ id, atualizar }: { id: string; atualizar: () => Promise<unknown> }) {
  const r = useMemo(() => revisoes(id), [id]);
  const { data, error, reload } = useResource(
    // A lista só diz se a revisão mais nova já chegou ao servidor; sem ela, a tela segue.
    useCallback(() => Promise.all([r.draft(), api.listVersions(), r.list().catch(() => null)]), [r]),
  );
  const [aberto, setAberto] = useState(false);
  // A prévia que veio no 409 (o efeito mudou, por exemplo pelo arquivo da máquina): a janela confirma esta.
  const [nova, setNova] = useState<Preview & { baseRevision: number }>();
  const [info, setInfo] = useState("");
  const [falha, setFalha] = useState("");
  // A revisão foi publicada, mas não chegou ao servidor: o caminho é aplicar de novo em Revisões.
  const [aplicar, setAplicar] = useState(false);
  const avisar = (texto: string, naoAplicada = false) => {
    setFalha(texto);
    setAplicar(naoAplicada);
  };
  // Depois de publicar, salvar ou descartar, o rascunho na tela é o de antes até a leitura nova dar
  // certo: nada de aviso, Publicar ou formulário que dependa dele.
  const [leitura, setLeitura] = useState<"ok" | "lendo" | "falhou">("ok");
  const velha = leitura !== "ok";
  // Cada leitura ganha um número, como em Revisões: a tela só destrava quando a mais nova termina.
  // Uma leitura antiga que chega antes dela (Salvar e Descartar em curso juntos) não destrava nada.
  const vezLeitura = useRef(0);
  async function ler(...junto: Promise<unknown>[]) {
    const minha = ++vezLeitura.current;
    setLeitura("lendo");
    const [ok] = await Promise.all([reload(), ...junto]);
    if (minha === vezLeitura.current) setLeitura(ok ? "ok" : "falhou");
    return ok;
  }
  if (error && !data) return <ErroAoCarregar error={error} onRetry={reload} />;
  if (!data) return <span className="skeleton" aria-busy="true" />;
  const [draft, versions, lista] = data;
  const noServidor = lista?.appliedRevision;

  return (
    <section className={`panel ${styles.join}`}>
      <h2>Configurações</h2>
      {leitura === "falhou" && (
        <div role="status" className={`notice ${css.draft}`}>
          <CircleAlert />
          <span>
            Não deu para ler o rascunho depois da mudança, então a tela pode estar desatualizada. Atualizar só
            lê de novo; não repete a mudança.
          </span>
          <button type="button" className="btn" onClick={() => ler()}>
            Atualizar
          </button>
        </div>
      )}
      {velha ? null : draft.saved ? (
        <div className={`notice notice-info ${css.draft}`}>
          <FilePen />
          <span>
            Há um rascunho salvo {haQuanto(draft.updatedAt)}
            {draft.updatedBy && ` por ${draft.updatedBy}`}, com {draft.changes.length}{" "}
            {draft.changes.length === 1 ? "mudança" : "mudanças"}. O servidor ainda não mudou.
          </span>
          <button
            type="button"
            className="btn"
            onClick={async () => {
              if (!confirm("Descartar o rascunho? O servidor não muda.")) return;
              try {
                await r.discard();
                setInfo("Rascunho descartado.");
              } catch (err) {
                avisar(err instanceof Error ? err.message : "Não foi possível descartar.");
              }
              await ler();
            }}
          >
            Descartar
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!draft.changes.length}
            onClick={() => {
              setNova(undefined);
              setAberto(true);
            }}
          >
            Publicar
          </button>
        </div>
      ) : (
        <p className="muted">
          Estes são os valores da revisão {draft.baseRevision}, a mais nova. Salvar guarda um rascunho; o
          servidor só muda quando você publica.
        </p>
      )}
      {/* Logo depois da falha ao publicar, o aviso de erro abaixo já diz isso com o mesmo link. */}
      {noServidor != null && noServidor !== draft.baseRevision && !aplicar && !velha && (
        <p className="notice notice-error">
          <CircleAlert />
          <span>
            O servidor ainda usa a revisão {noServidor}: a {draft.baseRevision} não chegou a ele.{" "}
            <Link href={`/servidores/${id}/revisoes`}>Abrir Revisões para aplicar de novo</Link>
          </span>
        </p>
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
          <span>
            {falha}{" "}
            {aplicar && <Link href={`/servidores/${id}/revisoes`}>Abrir Revisões para aplicar de novo</Link>}
          </span>
        </p>
      )}
      <fieldset className={css.trava} disabled={velha} aria-busy={leitura === "lendo" || undefined}>
        <Formulario
          key={`${draft.baseRevision}-${draft.updatedAt}`}
          draft={draft}
          versions={versions}
          onSave={async (body) => {
            await r.save(body);
            setInfo("Rascunho salvo.");
            avisar("");
            await ler();
          }}
        />
      </fieldset>
      <ConfirmarMudancas
        open={aberto}
        title="Publicar o rascunho?"
        comparison={nova ?? draft}
        confirmLabel="Publicar"
        withNote
        // A janela pode abrir com Salvar ou Descartar ainda em curso: quando a leitura nova começa, a
        // prévia é a do rascunho de antes. Publicar trava até a leitura terminar, ou de vez se ela falha.
        travado={
          leitura === "lendo"
            ? "Lendo o rascunho de novo. Publicar volta quando a leitura terminar."
            : leitura === "falhou"
              ? "A leitura do rascunho de agora falhou, então esta prévia pode estar velha. Cancele e use Atualizar antes de publicar."
              : undefined
        }
        onClose={() => {
          setAberto(false);
          setNova(undefined);
        }}
        onConfirm={async (confirmDowngrade, note) => {
          const previa = nova ?? draft;
          // Publicar usa o rascunho: o "Rascunho salvo." de antes deixa de valer, dê certo ou não.
          setInfo("");
          let lido = false;
          try {
            const p = await r.publish({
              baseRevision: previa.baseRevision,
              version: previa.version,
              confirmDowngrade,
              note: note || undefined,
            });
            setInfo(`Publicado como revisão ${p.revision.number}. ${APLICADO[p.applied]}`);
            avisar("");
            setAberto(false);
          } catch (err) {
            // O efeito mudou e a API mandou a prévia de agora: a janela mostra esta e pede de novo.
            const agora = previaNova(err);
            if (agora) {
              setNova(agora);
              throw new Error(
                `Algo mudou depois que você abriu esta janela.${efeitoMudou(previa.needs, agora.needs)} Confira a prévia nova e publique de novo.`,
              );
            }
            setNova(undefined);
            // A prévia mudou (outra gravação ou outra revisão): a janela fica aberta com a nova.
            // Sem a leitura nova, não há prévia nova para conferir: a mensagem não promete uma.
            if (err instanceof ApiError && DESATUALIZADA.has(err.code)) {
              lido = true;
              const ok = await ler(atualizar());
              throw new Error(
                ok
                  ? "O rascunho mudou depois que você abriu esta janela. Confira a prévia nova e publique de novo."
                  : "O rascunho mudou depois que você abriu esta janela. Nada foi publicado.",
              );
            }
            if (!(err instanceof ApiError && err.code === "revisao_nao_aplicada")) throw err;
            avisar(err.message, true);
            setAberto(false);
          } finally {
            // O topo mostra na hora o estado depois do reinício, sem esperar a próxima leitura.
            if (!lido) await ler(atualizar());
          }
        }}
      >
        <p>O servidor passa a usar estas configurações, e o painel guarda uma revisão nova no histórico.</p>
      </ConfirmarMudancas>
    </section>
  );
}

export default function ConfiguracoesPage() {
  return (
    <Ferramenta>
      {(server, atualizar) => <Configuracoes id={server.id} atualizar={atualizar} key={server.id} />}
    </Ferramenta>
  );
}
