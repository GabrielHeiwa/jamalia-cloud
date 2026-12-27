"use client";

import { CircleAlert, CircleCheck, FilePen } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { ErroAoCarregar } from "@/components/carregando";
import { api, type MinecraftVersion } from "@/lib/api";
import { type Draft, type DraftInput, revisoes } from "@/lib/api/revisoes";
import { haQuanto, memoria } from "@/lib/formato";
import { useResource } from "@/lib/use-resource";
import { Ferramenta } from "../ferramenta";
import styles from "../servidor.module.css";
import css from "./configuracoes.module.css";

const MEMORIAS = [1024, 2048, 3072, 4096, 6144, 8192, 12288, 16384];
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
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const body: DraftInput = {
    minecraftVersion: version,
    memoryMb: memory,
    cpuPercent: numero(cpu),
    diskMb: numero(disk),
    properties: c.properties,
    secrets: {},
  };
  // No primeiro desenho, o corpo é o da configuração que chegou.
  const [original] = useState(() => JSON.stringify(body));
  const dirty = JSON.stringify(body) !== original;
  const opcoes = (lista: (string | number)[], atual: string | number) =>
    lista.includes(atual) ? lista : [atual, ...lista];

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
                {memoria(Number(mb))}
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
      {error && (
        <p className="notice notice-error" role="alert">
          <CircleAlert />
          {error}
        </p>
      )}
      <div className={css.actions}>
        <button type="submit" className={dirty ? "btn btn-primary" : "btn"} disabled={!dirty || sending}>
          {sending ? "Salvando…" : "Salvar rascunho"}
        </button>
        <span className="hint muted">{dirty ? "Salvar não muda o servidor." : "Nada novo para salvar."}</span>
      </div>
    </form>
  );
}

function Configuracoes({ id }: { id: string }) {
  const r = useMemo(() => revisoes(id), [id]);
  const { data, error, reload } = useResource(
    useCallback(() => Promise.all([r.draft(), api.listVersions()]), [r]),
  );
  const [info, setInfo] = useState("");
  const [falha, setFalha] = useState("");
  if (error && !data) return <ErroAoCarregar error={error} onRetry={reload} />;
  if (!data) return <span className="skeleton" aria-busy="true" />;
  const [draft, versions] = data;

  return (
    <section className={`panel ${styles.join}`}>
      <h2>Configurações</h2>
      {draft.saved ? (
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
                setFalha(err instanceof Error ? err.message : "Não foi possível descartar.");
              }
              await reload();
            }}
          >
            Descartar
          </button>
        </div>
      ) : (
        <p className="muted">
          Estes são os valores da revisão {draft.baseRevision}, a mais nova. Salvar guarda um rascunho; o
          servidor só muda quando você publica.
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
          {falha}
        </p>
      )}
      <Formulario
        key={`${draft.baseRevision}-${draft.updatedAt}`}
        draft={draft}
        versions={versions}
        onSave={async (body) => {
          await r.save(body);
          setInfo("Rascunho salvo.");
          setFalha("");
          await reload();
        }}
      />
    </section>
  );
}

export default function ConfiguracoesPage() {
  return <Ferramenta>{(server) => <Configuracoes id={server.id} key={server.id} />}</Ferramenta>;
}
