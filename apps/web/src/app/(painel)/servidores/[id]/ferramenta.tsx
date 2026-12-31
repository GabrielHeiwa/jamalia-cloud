"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { type ReactNode, useCallback } from "react";
import { ErroAoCarregar } from "@/components/carregando";
import { ServerStatus } from "@/components/status";
import { api, type Server } from "@/lib/api";
import { useResource } from "@/lib/use-resource";
import { Secoes } from "./secoes";
import styles from "./servidor.module.css";

/** `atualizar` relê o estado do topo na hora, como depois de publicar com reinício. */
type Conteudo = (server: Server, atualizar: () => Promise<unknown>) => ReactNode;

export function Ferramenta({ children }: { children: Conteudo }) {
  const { id } = useParams<{ id: string }>();
  const { data, error, reload } = useResource(
    useCallback(() => api.getServer(id), [id]),
    5000,
  );
  if (error && !data) return <ErroAoCarregar error={error} onRetry={reload} />;
  if (!data || data.id !== id) return <span className="skeleton" aria-busy="true" />;
  return (
    <>
      <title>{`${data.name} · Jamalia Cloud`}</title>
      <nav className={styles.crumbs} aria-label="Caminho">
        <Link href="/servidores">Servidores</Link>
        <span aria-hidden="true">/</span>
        {data.name}
      </nav>
      <div className={styles.title}>
        <h1>{data.name}</h1>
        <ServerStatus state={data.state} />
      </div>
      <Secoes id={id} />
      {error && <ErroAoCarregar error={error} onRetry={reload} />}
      {children(data, reload)}
    </>
  );
}
