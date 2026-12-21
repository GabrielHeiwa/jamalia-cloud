"use client";

import { CircleAlert, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { ErroAoCarregar } from "@/components/carregando";
import { ApiError } from "@/lib/api";
import { useResource } from "@/lib/use-resource";
import { Ferramenta } from "../ferramenta";
import styles from "../servidor.module.css";
import { lista, type Player } from "./lista";

function Jogadores({ id }: { id: string }) {
  const router = useRouter();
  const api = useMemo(() => lista(id), [id]);
  const { data, error, reload } = useResource(api.ver);
  const [nome, setNome] = useState("");
  const [erro, setErro] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [remover, setRemover] = useState<Player>();
  const name = nome.trim();

  async function mudar(player?: Player) {
    setInfo("");
    setErro("");
    setBusy(true);
    try {
      if (player) {
        await api.remover(player.uuid);
        setInfo(`${player.name} saiu da lista.`);
        setRemover(undefined);
      } else {
        if (!/^[A-Za-z0-9_]{3,16}$/.test(name))
          return setErro("Use de 3 a 16 letras sem acento, números ou sublinhados.");
        if (data?.players.some((p) => p.name.toLowerCase() === name.toLowerCase()))
          return setErro("Este jogador já está na lista.");
        const novo = await api.adicionar(name);
        setInfo(`${novo.name} entrou na lista.`);
        setNome("");
      }
      await reload();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return router.replace("/entrar");
      setErro(e instanceof ApiError ? e.message : "Não foi possível atualizar a lista. Tente de novo.");
    } finally {
      setBusy(false);
    }
  }
  if (error) return <ErroAoCarregar error={error} onRetry={reload} />;
  if (!data)
    return (
      <span className="skeleton" role="status">
        Carregando lista…
      </span>
    );
  return (
    <section className={`panel ${styles.join}`} aria-label="Jogadores permitidos">
      <div className={styles.row}>
        <h2>Jogadores permitidos</h2>
        <span className={`status ${data.enabled ? "status-ok" : "status-idle"}`}>
          {data.enabled ? "Lista ligada" : "Lista desligada"}
        </span>
      </div>
      <p className="muted">
        A lista vem ligada por padrão.{" "}
        {data.enabled
          ? "Só quem está aqui pode entrar no servidor."
          : "Agora, jogadores fora da lista também podem entrar."}
      </p>
      <form
        className="field"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && !remover) void mudar();
        }}
      >
        <label htmlFor="jogador">Nome no Minecraft</label>
        <div className={styles.command}>
          <input
            id="jogador"
            className="input"
            value={nome}
            onChange={(e) => {
              setNome(e.target.value);
              setErro("");
              setInfo("");
            }}
            autoComplete="off"
            spellCheck={false}
            placeholder="Exemplo: Lua_07"
            disabled={busy || !!remover}
          />
          <button className="btn btn-primary" type="submit" disabled={!name || busy || !!remover}>
            <Plus />
            Adicionar
          </button>
        </div>
      </form>
      {erro && (
        <div role="alert" className="notice notice-error">
          <CircleAlert />
          {erro}
        </div>
      )}
      {info && (
        <span role="status" className="muted">
          {info}
        </span>
      )}
      {!data.players.length ? (
        <p className="muted">Nenhum jogador na lista.</p>
      ) : (
        <div>
          {data.players.map((p) => (
            <div className={`${styles.row} ${styles.player}`} key={p.uuid}>
              {remover?.uuid === p.uuid ? (
                <>
                  <strong>Remover {p.name} da lista?</strong>
                  <div className={styles.power}>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => {
                        setRemover(undefined);
                        setErro("");
                      }}
                    >
                      Cancelar
                    </button>
                    <button type="button" className="btn btn-danger" disabled={busy} onClick={() => mudar(p)}>
                      Confirmar remoção
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <strong>{p.name}</strong>
                  <button
                    className="btn btn-quiet-danger"
                    type="button"
                    aria-label={`Remover ${p.name}`}
                    disabled={busy || !!remover}
                    onClick={() => {
                      setErro("");
                      setInfo("");
                      setRemover(p);
                    }}
                  >
                    Remover
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
export default function JogadoresPage() {
  return <Ferramenta>{(server) => <Jogadores key={server.id} id={server.id} />}</Ferramenta>;
}
