"use client";

import { CircleAlert, Download, FileText, Folder, Lock, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api";
import { Ferramenta } from "../ferramenta";
import styles from "../servidor.module.css";
import {
  baixar,
  enviar,
  type Gerenciado,
  gerenciado,
  type Item,
  ler,
  limiteEditor,
  listar,
  mib,
  salvar,
} from "./arquivos";
import css from "./lista.module.css";

function Arquivos({ id }: { id: string }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [path, setPath] = useState("/");
  const [items, setItems] = useState<Item[]>();
  const [managed, setManaged] = useState<Gerenciado[]>([]);
  const [editor, setEditor] = useState<{ item: Item; text: string; managed?: Gerenciado }>();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState("");
  const [info, setInfo] = useState("");
  const dirty = editor && editor.text !== draft;
  useEffect(() => {
    if (!dirty) return;
    function avisar(e: BeforeUnloadEvent) {
      e.preventDefault();
    }
    function link(e: MouseEvent) {
      if (
        e.target instanceof Element &&
        e.target.closest("a[href]") &&
        !confirm("Descartar as alterações sem salvar?")
      )
        e.preventDefault();
    }
    window.addEventListener("beforeunload", avisar);
    document.addEventListener("click", link, true);
    return () => {
      window.removeEventListener("beforeunload", avisar);
      document.removeEventListener("click", link, true);
    };
  }, [dirty]);

  const executar = useCallback(
    async (job: () => Promise<void>) => {
      setBusy(true);
      setErro("");
      setInfo("");
      try {
        await job();
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return router.replace("/entrar");
        setErro(e instanceof Error ? e.message : "Falha ao acessar os arquivos. Tente novamente.");
      } finally {
        setBusy(false);
      }
    },
    [router],
  );
  const pasta = useCallback(
    async (next: string) => {
      const rows = await listar(id, next);
      setItems(rows.entries);
      setManaged(rows.managed);
      setPath(next);
      setEditor(undefined);
    },
    [id],
  );
  useEffect(() => {
    void executar(() => pasta("/"));
  }, [executar, pasta]);

  function abrir(item: Item) {
    // A API já diz que o editor não abre esse arquivo: explica o motivo em vez de um botão morto.
    if (item.type === "file" && item.editable === false) {
      setInfo("");
      setErro((item.size ?? 0) > 2 * mib ? limiteEditor : "Este arquivo não é texto. Use Baixar.");
      return;
    }
    return executar(async () => {
      if (item.type === "directory") return pasta(item.path);
      const text = await ler(id, item.path);
      setEditor({ item, text, managed: gerenciado(managed, item) });
      setDraft(text);
    });
  }
  function download(item: Item) {
    return executar(async () => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(await baixar(id, item.path));
      a.download = item.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    });
  }
  function upload(files: File[]) {
    if (!files.length) return;
    const conflicts = items?.filter((item) => files.some((f) => f.name === item.name));
    if (conflicts?.some((c) => c.type === "directory")) {
      setErro("Já existe uma pasta com esse nome.");
      return;
    }
    if (conflicts?.length && !confirm(`Substituir ${conflicts.map((c) => c.name).join(", ")}?`)) return;
    void executar(async () => {
      await enviar(id, path, files);
      await pasta(path);
      setInfo("Envio concluído.");
    });
  }
  return (
    <section className={`panel ${styles.join}`}>
      <div className={styles.row}>
        <h2>Arquivos</h2>
        {!editor && (
          <>
            <input
              hidden
              type="file"
              multiple
              ref={input}
              onChange={(e) => {
                upload(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
            <button
              className="btn btn-primary"
              type="button"
              disabled={busy || !items}
              onClick={() => input.current?.click()}
            >
              <Upload />
              Enviar arquivos
            </button>
          </>
        )}
      </div>
      <div className={styles.row}>
        <strong className={css.path}>{editor?.item.path ?? (path === "/" ? "Pasta inicial" : path)}</strong>
        {(editor || path !== "/") && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              if (dirty && !confirm("Descartar as alterações sem salvar?")) return;
              void executar(() => pasta(editor ? path : path.split("/").slice(0, -1).join("/") || "/"));
            }}
          >
            Voltar
          </button>
        )}
      </div>
      {erro && (
        <div role="alert" className="notice notice-error">
          <CircleAlert />
          {erro}
          {!items && (
            <button type="button" className="btn" onClick={() => executar(() => pasta("/"))}>
              Tentar de novo
            </button>
          )}
        </div>
      )}
      {(info || busy) && <span role="status">{busy ? "Aguarde…" : info}</span>}
      {editor?.managed && (
        <p className="notice notice-info">
          <Lock />
          <span>
            Somente leitura. {editor.managed.message}{" "}
            <Link href={`/servidores/${id}/configuracoes`}>Abrir Configurações</Link>
          </span>
        </p>
      )}
      {editor ? (
        <>
          <textarea
            className={`input ${css.editor}`}
            aria-label="Conteúdo"
            spellCheck={false}
            readOnly={busy || !!editor.managed}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setInfo("");
            }}
          />
          <div className={styles.row}>
            <button type="button" className="btn" disabled={busy} onClick={() => download(editor.item)}>
              <Download />
              Baixar
            </button>
            {!editor.managed && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !dirty}
                onClick={() =>
                  executar(async () => {
                    await salvar(id, editor.item.path, draft);
                    setEditor({ ...editor, text: draft });
                    setInfo("Arquivo salvo.");
                  })
                }
              >
                Salvar
              </button>
            )}
          </div>
        </>
      ) : (
        <div>
          {items?.length === 0 && <p className="muted">Pasta vazia.</p>}
          {items?.map((item) => (
            <div key={item.path} className={css.item}>
              <button type="button" disabled={busy} className={css.open} onClick={() => abrir(item)}>
                {item.type === "directory" ? <Folder size={18} /> : <FileText size={18} />}
                <span>{item.name}</span>
              </button>
              {item.type === "file" && (
                <button
                  className="btn"
                  type="button"
                  disabled={busy}
                  aria-label={`Baixar ${item.name}`}
                  onClick={() => download(item)}
                >
                  <Download />
                  Baixar
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
export default function ArquivosPage() {
  return <Ferramenta>{(server) => <Arquivos id={server.id} key={server.id} />}</Ferramenta>;
}
