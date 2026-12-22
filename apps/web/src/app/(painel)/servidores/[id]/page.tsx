"use client";

import { Check, CircleAlert, Copy, Play, RotateCw, Square } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AceitarEula } from "@/components/aceitar-eula";
import { ErroAoCarregar } from "@/components/carregando";
import { ConfirmarApagar } from "@/components/confirmar-apagar";
import { ServerStatus } from "@/components/status";
import { ApiError, api, type PowerAction } from "@/lib/api";
import { memoria } from "@/lib/formato";
import { useResource } from "@/lib/use-resource";
import tela from "../../tela.module.css";
import { Secoes } from "./secoes";
import styles from "./servidor.module.css";

const BUSY = new Set(["installing", "starting", "stopping"]);

// E1-09: ligar, desligar e reiniciar, com o estado ao vivo do Wings. Atualiza a cada 2 s.
// E1-08: se o servidor espera o aceite da EULA, a janela de aceite abre sozinha uma vez e no botão Ligar.
export default function ServidorPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const carregar = useCallback(() => Promise.all([api.getServer(id), api.listMachines()]), [id]);
  const { data, error, reload } = useResource(carregar, 2_000);
  const [server, machines] = data ?? [];
  const machine = machines?.find((m) => m.id === server?.machineId);
  const [actionError, setActionError] = useState("");
  const [pending, setPending] = useState<PowerAction>();
  const [copied, setCopied] = useState(false);
  const [eulaOpen, setEulaOpen] = useState(false);
  const asked = useRef(false);
  const awaitingEula = server?.state === "awaiting_eula";

  useEffect(() => {
    if (!awaitingEula || asked.current) return;
    asked.current = true;
    setEulaOpen(true);
  }, [awaitingEula]);

  async function power(action: PowerAction) {
    if (action === "start" && awaitingEula) return setEulaOpen(true);
    setPending(action);
    setActionError("");
    try {
      await api.power(id, action);
      await reload();
    } catch (err) {
      if (err instanceof ApiError && err.code === "eula_pendente") setEulaOpen(true);
      else setActionError(err instanceof ApiError ? err.message : "Não foi possível mudar o estado.");
    } finally {
      setPending(undefined);
    }
  }

  async function copy(text: string) {
    await navigator.clipboard.writeText(text).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  if (error && !server) return <ErroAoCarregar error={error} onRetry={reload} />;
  if (!server) return <span className="skeleton" style={{ height: 120 }} aria-busy="true" />;

  const busy = BUSY.has(server.state) || pending !== undefined;
  const running = server.state === "running";
  const address = server.joinAddress;

  return (
    <>
      <title>{`${server.name} · Jamalia Cloud`}</title>
      <nav className={styles.crumbs} aria-label="Caminho">
        <Link href="/servidores">Servidores</Link>
        <span aria-hidden="true">/</span>
        <span>{server.name}</span>
      </nav>

      <div className={tela.header}>
        <div>
          <div className={styles.title}>
            <h1>{server.name}</h1>
            <ServerStatus state={server.state} />
          </div>
        </div>
        <div className={styles.power}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || running || server.state === "install_failed"}
            onClick={() => power("start")}
          >
            <Play />
            Ligar
          </button>
          <button type="button" className="btn" disabled={busy || !running} onClick={() => power("restart")}>
            <RotateCw />
            Reiniciar
          </button>
          <button type="button" className="btn" disabled={busy || !running} onClick={() => power("stop")}>
            <Square />
            Desligar
          </button>
        </div>
      </div>

      {actionError && (
        <p className="notice notice-error" role="alert">
          <CircleAlert />
          {actionError}
        </p>
      )}
      {server.state === "installing" && (
        <p className="notice notice-info">
          <CircleAlert />
          Baixando e instalando o Paper {server.minecraftVersion}. Leva alguns minutos; depois é só ligar.
        </p>
      )}
      {awaitingEula && (
        <div className={`notice notice-info ${styles.eula}`}>
          <CircleAlert />
          <span>Instalado. Falta aceitar a EULA do Minecraft para ligar.</span>
          <button type="button" className="btn" onClick={() => setEulaOpen(true)}>
            Ler e aceitar
          </button>
        </div>
      )}
      <AceitarEula
        open={eulaOpen}
        onClose={() => setEulaOpen(false)}
        onAccept={async () => {
          await api.acceptEula(id);
          await reload();
        }}
      />

      <Secoes id={id} />
      <section className={`panel ${styles.join}`} aria-labelledby="endereco">
        <div>
          <h2 id="endereco">Endereço para jogar</h2>
          <p className="muted">
            Passe para os amigos. No Minecraft: Multijogador, Adicionar servidor, e cole o endereço.
            {!running && " Ele só funciona com o servidor ligado."}
          </p>
        </div>
        <div className={styles.address}>
          <span className="mono" data-testid="endereco">
            {address}
          </span>
          <button type="button" className="btn" onClick={() => copy(address)}>
            {copied ? <Check /> : <Copy />}
            {copied ? "Copiado" : "Copiar"}
          </button>
        </div>
      </section>

      <section className={`panel ${styles.details}`} aria-labelledby="detalhes">
        <h2 id="detalhes">Detalhes</h2>
        <dl>
          <dt>Jogo</dt>
          <dd>Minecraft Java · Paper</dd>
          <dt>Versão</dt>
          <dd className="num">{server.minecraftVersion}</dd>
          <dt>Memória</dt>
          <dd className="num">Até {memoria(server.memoryMb)}</dd>
          <dt>Porta</dt>
          <dd className="mono">{server.port}</dd>
          <dt>Máquina</dt>
          <dd>{machine?.name ?? "—"}</dd>
          <dt>Criado em</dt>
          <dd className="num">
            {server.createdAt
              ? new Date(server.createdAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })
              : "—"}
          </dd>
        </dl>
      </section>

      <section className={`panel ${styles.danger}`} aria-labelledby="apagar">
        <div>
          <h2 id="apagar">Apagar servidor</h2>
          <p className="muted">Remove o servidor e o mundo salvo nesta máquina.</p>
        </div>
        <ConfirmarApagar
          what="servidor"
          name={server.name}
          consequence="O servidor é desligado e o mundo salvo é apagado desta máquina. Não dá para desfazer."
          onConfirm={async (typed) => {
            await api.deleteServer(id, typed);
            router.replace("/servidores");
          }}
        />
      </section>
    </>
  );
}
