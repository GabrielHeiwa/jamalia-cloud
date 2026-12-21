"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { ErroAoCarregar, LinhasCarregando } from "@/components/carregando";
import { ServerStatus } from "@/components/status";
import { api } from "@/lib/api";
import { memoria } from "@/lib/formato";
import { useResource } from "@/lib/use-resource";
import styles from "../tela.module.css";

const carregar = () => Promise.all([api.listServers(), api.listMachines()]);

export default function ServidoresPage() {
  const { data, error, loading, reload } = useResource(carregar, 5_000);
  const [servers, machines] = data ?? [];
  const machineName = (id: string) => machines?.find((m) => m.id === id)?.name ?? "—";

  const criar = (
    <Link href="/servidores/novo" className="btn btn-primary">
      <Plus />
      Criar servidor
    </Link>
  );

  return (
    <>
      <title>Servidores · Jamalia Cloud</title>
      <div className={styles.header}>
        <div>
          <h1>Servidores</h1>
          <p className="muted">Servidores de Minecraft criados por este painel, em todas as máquinas.</p>
        </div>
        {servers && servers.length > 0 && criar}
      </div>

      {error && <ErroAoCarregar error={error} onRetry={reload} />}

      {servers?.length === 0 ? (
        <div className={`panel ${styles.empty}`}>
          <h2>Nenhum servidor ainda</h2>
          <p>
            Crie o primeiro: escolha a máquina, a versão do Minecraft e quanta memória ele pode usar. Depois é
            só ligar e passar o endereço para os amigos.
          </p>
          {criar}
        </div>
      ) : (
        <div className={`panel ${styles.scroll}`}>
          <table className="table">
            <thead>
              <tr>
                <th>Nome</th>
                <th>Estado</th>
                <th>Endereço para jogar</th>
                <th>Máquina</th>
                <th>Memória</th>
              </tr>
            </thead>
            <tbody>
              {loading && !servers && <LinhasCarregando colunas={5} />}
              {servers?.map((server) => (
                <tr key={server.id} data-testid="servidor">
                  <td>
                    <div className={styles.name}>
                      <Link href={`/servidores/${server.id}`}>{server.name}</Link>
                      <span>Minecraft Java · Paper {server.minecraftVersion}</span>
                    </div>
                  </td>
                  <td data-label="Estado">
                    <ServerStatus state={server.state} />
                  </td>
                  <td data-label="Endereço para jogar" className="mono">
                    {server.joinAddress ?? `porta ${server.port}`}
                  </td>
                  <td data-label="Máquina">{machineName(server.machineId)}</td>
                  <td data-label="Memória" className="num">
                    {memoria(server.memoryMb)}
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
