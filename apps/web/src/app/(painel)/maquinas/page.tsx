"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { ErroAoCarregar, LinhasCarregando } from "@/components/carregando";
import { MachineStatus } from "@/components/status";
import { maquinas } from "@/lib/api";
import { haQuanto, memoria } from "@/lib/formato";
import { useResource } from "@/lib/use-resource";
import styles from "../tela.module.css";

const cadastrar = (
  <Link href="/maquinas/nova" className="btn btn-primary">
    <Plus />
    Cadastrar máquina
  </Link>
);

// E1-06: lista as máquinas conectadas e se cada uma responde. Dados reais da API, atualizados a cada 10 s.
export default function MaquinasPage() {
  const { data: machines, error, loading, reload } = useResource(maquinas.list, 10_000);

  return (
    <>
      <title>Máquinas · Jamalia Cloud</title>
      <div className={styles.header}>
        <div>
          <h1>Máquinas</h1>
          <p className="muted">
            Computadores Linux com o Wings, ligados a este painel. Os servidores de jogo rodam neles.
          </p>
        </div>
        {machines?.length ? cadastrar : null}
      </div>

      {error && <ErroAoCarregar error={error} onRetry={reload} />}

      {machines?.length === 0 ? (
        <div className={`panel ${styles.empty}`}>
          <h2>Nenhuma máquina conectada</h2>
          <p>
            Cadastre a máquina, baixe o arquivo de configuração e suba o Wings nela. Assim que ele responder,
            ela aparece aqui como respondendo.
          </p>
          {cadastrar}
        </div>
      ) : (
        <div className={`panel ${styles.scroll}`}>
          <table className="table">
            <thead>
              <tr>
                <th>Nome</th>
                <th>Estado</th>
                <th>Memória reservada</th>
                <th>Disco livre</th>
                <th>Servidores</th>
                <th>Última resposta</th>
              </tr>
            </thead>
            <tbody>
              {loading && !machines && <LinhasCarregando colunas={6} />}
              {machines?.map((machine) => (
                <tr key={machine.id} data-testid="maquina">
                  <td>
                    <div className={styles.name}>
                      <Link href={`/maquinas/${machine.id}`}>{machine.name}</Link>
                      <span className="mono">{machine.address}</span>
                    </div>
                  </td>
                  <td data-label="Estado">
                    <MachineStatus status={machine.status} />
                  </td>
                  <td data-label="Memória reservada" className="num">
                    {machine.memoryTotalMb
                      ? `${memoria(machine.memoryReservedMb ?? 0)} de ${memoria(machine.memoryTotalMb)}`
                      : "—"}
                  </td>
                  <td data-label="Disco livre" className="num">
                    {machine.diskFreeMb != null ? memoria(machine.diskFreeMb) : "—"}
                  </td>
                  <td data-label="Servidores" className="num">
                    {machine.serverCount ?? "—"}
                  </td>
                  <td data-label="Última resposta" className="muted">
                    {haQuanto(machine.lastSeenAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
