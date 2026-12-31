"use client";

import { CircleAlert, Download } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useState } from "react";
import { ErroAoCarregar } from "@/components/carregando";
import { MachineStatus } from "@/components/status";
import { ApiError, baixarConfig, maquinas } from "@/lib/api";
import { haQuanto, memoria } from "@/lib/formato";
import { useResource } from "@/lib/use-resource";
import servidor from "../../servidores/[id]/servidor.module.css";
import tela from "../../tela.module.css";
import styles from "../maquina.module.css";
import { PastaBackups } from "./pasta-backups";

// E1-06: detalhe de uma máquina, atualizado a cada 10 s, e o config.yml do Wings para baixar de novo.
export default function MaquinaPage() {
  const { id } = useParams<{ id: string }>();
  const carregar = useCallback(() => maquinas.get(id), [id]);
  const { data: machine, error, reload } = useResource(carregar, 10_000);
  const [downloadError, setDownloadError] = useState("");

  async function baixar() {
    setDownloadError("");
    try {
      baixarConfig(await maquinas.wingsConfig(id));
    } catch (err) {
      setDownloadError(err instanceof ApiError ? err.message : "Não foi possível baixar o arquivo.");
    }
  }

  if (error && !machine) return <ErroAoCarregar error={error} onRetry={reload} />;
  if (!machine) return <span className="skeleton" style={{ height: 120 }} aria-busy="true" />;

  const nada = "—";
  return (
    <>
      <title>{`${machine.name} · Jamalia Cloud`}</title>
      <nav className={servidor.crumbs} aria-label="Caminho">
        <Link href="/maquinas">Máquinas</Link>
        <span aria-hidden="true">/</span>
        <span>{machine.name}</span>
      </nav>

      <div className={tela.header}>
        <div>
          <div className={servidor.title}>
            <h1>{machine.name}</h1>
            <MachineStatus status={machine.status} />
          </div>
        </div>
      </div>

      {machine.status === "offline" && (
        <p className="notice notice-error">
          <CircleAlert />
          {machine.lastSeenAt
            ? `O Wings parou de responder ${haQuanto(machine.lastSeenAt)}. Confira se ele está ligado nesta máquina.`
            : "O Wings ainda não respondeu. Suba o Wings com o config.yml desta máquina."}
        </p>
      )}

      <section className={`panel ${servidor.details}`} aria-labelledby="detalhes">
        <h2 id="detalhes">Detalhes</h2>
        <dl>
          <dt>Endereço para jogar</dt>
          <dd className="mono">{machine.address}</dd>
          <dt>Última resposta</dt>
          <dd>{haQuanto(machine.lastSeenAt)}</dd>
          <dt>Memória reservada</dt>
          <dd className="num">
            {machine.memoryTotalMb
              ? `${memoria(machine.memoryReservedMb ?? 0)} de ${memoria(machine.memoryTotalMb)}`
              : nada}
          </dd>
          <dt>Disco livre</dt>
          <dd className="num">{machine.diskFreeMb != null ? memoria(machine.diskFreeMb) : nada}</dd>
          <dt>Servidores</dt>
          <dd className="num">{machine.serverCount ?? nada}</dd>
          <dt>Versão do Wings</dt>
          <dd className="mono">{machine.wingsVersion ?? nada}</dd>
          <dt>Wings</dt>
          <dd className="mono">
            {machine.wingsHost}:{machine.wingsPort} · SFTP {machine.sftpPort}
          </dd>
          <dt>Pasta dos dados</dt>
          <dd className="mono">{machine.dataDir}</dd>
        </dl>
      </section>

      <PastaBackups machine={machine} onSaved={reload} />

      <section className={`panel ${styles.config}`} aria-labelledby="config">
        <div>
          <h2 id="config">Configuração do Wings</h2>
          <p className="muted">
            Para reinstalar o Wings sem trocar a senha da máquina. Trate o arquivo como senha.
          </p>
        </div>
        <button type="button" className="btn" onClick={baixar}>
          <Download />
          Baixar config.yml
        </button>
        {downloadError && (
          <p className="notice notice-error" role="alert">
            <CircleAlert />
            {downloadError}
          </p>
        )}
      </section>
    </>
  );
}
