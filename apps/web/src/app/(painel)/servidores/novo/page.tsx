"use client";

import { CircleAlert } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { ErroAoCarregar } from "@/components/carregando";
import { MachineStatus } from "@/components/status";
import { ApiError, api } from "@/lib/api";
import { memoria } from "@/lib/formato";
import { useResource } from "@/lib/use-resource";
import tela from "../../tela.module.css";
import styles from "./novo.module.css";

// O contrato aceita de 1 GB a 64 GB. 4 GB é o padrão quando cabe na máquina.
const MEMORIAS = [1024, 2048, 3072, 4096, 6144, 8192, 12288, 16384];
const MEMORIA_PADRAO = 4096;
const carregar = () => Promise.all([api.listMachines(), api.listVersions()]);

// E1-07 e E1-08: criar servidor de Minecraft Java com Paper. O aceite da EULA é sempre do dono: sem ele o
// servidor é criado e fica aguardando o aceite, que a página do servidor pede antes de ligar.
export default function NovoServidorPage() {
  const router = useRouter();
  const { data, error: loadError, reload } = useResource(carregar);
  const [machines, versions] = data ?? [];
  const [machineId, setMachineId] = useState<string>();
  // E1-08: a caixa da EULA começa sempre desmarcada.
  const [eula, setEula] = useState(false);
  const [port, setPort] = useState("25565");
  const [error, setError] = useState<ApiError>();
  const [sending, setSending] = useState(false);

  const chosen = machines?.find(
    (m) => m.id === (machineId ?? machines.find((x) => x.status === "online")?.id),
  );
  // Sugere a primeira porta livre da máquina escolhida, até o dono digitar outra.
  const [portTyped, setPortTyped] = useState(false);
  const chosenId = chosen?.id;
  useEffect(() => {
    if (!chosenId || portTyped) return;
    let current = true;
    api.suggestPort(chosenId).then(
      (suggested) => current && setPort(String(suggested)),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [chosenId, portTyped]);
  const free = chosen?.memoryTotalMb ? chosen.memoryTotalMb - (chosen.memoryReservedMb ?? 0) : undefined;
  const fits = (mb: number) => free === undefined || mb <= free;
  // Escolha do dono, se ainda couber; senão 4 GB, ou a maior opção que cabe. Nunca fica uma opção bloqueada.
  const [memoryPick, setMemoryPick] = useState<number>();
  const memory =
    [memoryPick, MEMORIA_PADRAO].find((mb) => mb !== undefined && fits(mb)) ?? MEMORIAS.filter(fits).at(-1);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!chosen) return;
    const form = new FormData(event.currentTarget);
    setSending(true);
    setError(undefined);
    try {
      const server = await api.createServer({
        machineId: chosen.id,
        name: String(form.get("name")).trim(),
        minecraftVersion: String(form.get("version")),
        memoryMb: Number(form.get("memory")),
        port: Number(port),
        eulaAccepted: eula,
      });
      router.push(`/servidores/${server.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, "erro_desconhecido", "Algo deu errado."));
      setSending(false);
    }
  }

  return (
    <>
      <title>Criar servidor · Jamalia Cloud</title>
      <div className={tela.header}>
        <div>
          <h1>Criar servidor</h1>
          <p className="muted">
            Minecraft Java com Paper, que aceita plugins. Os jogadores entram com o Minecraft normal.
          </p>
        </div>
      </div>

      {loadError && <ErroAoCarregar error={loadError} onRetry={reload} />}

      <form className={`panel ${styles.form}`} onSubmit={submit} aria-busy={!data}>
        <fieldset className={styles.group}>
          <legend className="label">Máquina</legend>
          <div className={styles.machines}>
            {!machines && <span className="skeleton" style={{ height: 56 }} />}
            {machines?.length === 0 && (
              <p className={styles.none}>
                Nenhuma máquina conectada ainda. <Link href="/maquinas/nova">Conectar uma máquina</Link>
              </p>
            )}
            {machines?.map((machine) => (
              <label key={machine.id} className={styles.machine} data-disabled={machine.status === "offline"}>
                <input
                  type="radio"
                  name="machine"
                  value={machine.id}
                  checked={chosen?.id === machine.id}
                  disabled={machine.status === "offline"}
                  onChange={() => setMachineId(machine.id)}
                />
                <span className={tela.name}>
                  <strong>{machine.name}</strong>
                  <span className="mono">{machine.address}</span>
                </span>
                <MachineStatus status={machine.status} />
              </label>
            ))}
          </div>
        </fieldset>

        <div className="field">
          <label htmlFor="name">Nome</label>
          <input
            id="name"
            name="name"
            className="input"
            required
            maxLength={64}
            placeholder="Mundo dos amigos"
            aria-invalid={error?.code === "nome_em_uso"}
          />
          <span className="hint">Só para você reconhecer o servidor no painel.</span>
        </div>

        <div className={styles.row}>
          <div className="field">
            <label htmlFor="version">Versão do Minecraft</label>
            <select id="version" name="version" className="input" required disabled={!versions}>
              {versions?.map((v) => (
                <option key={v.version} value={v.version}>
                  {v.version}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="memory">Memória</label>
            <select
              id="memory"
              name="memory"
              className="input"
              value={memory ?? ""}
              onChange={(e) => setMemoryPick(Number(e.target.value))}
              aria-invalid={error?.code === "memoria_insuficiente"}
            >
              {MEMORIAS.map((mb) => (
                <option key={mb} value={mb} disabled={!fits(mb)}>
                  {memoria(mb)}
                </option>
              ))}
            </select>
            {free !== undefined && <span className="hint">Livre nesta máquina: {memoria(free)}</span>}
          </div>

          <div className="field">
            <label htmlFor="port">Porta</label>
            <input
              id="port"
              name="port"
              type="number"
              className="input mono"
              required
              min={1024}
              max={65535}
              value={port}
              onChange={(e) => {
                setPortTyped(true);
                setPort(e.target.value);
              }}
              aria-invalid={error?.code === "porta_em_uso"}
            />
          </div>
        </div>
        <p className="hint muted" data-testid="endereco-previsto">
          {chosen ? (
            <>
              Os amigos vão entrar por <strong className="mono">{`${chosen.address}:${port || "?"}`}</strong>.
            </>
          ) : (
            "Os amigos entram com o endereço da máquina e esta porta."
          )}{" "}
          Se a porta não abrir de fora, libere-a no roteador.
        </p>

        <div className={styles.eula}>
          <label className="check">
            <input type="checkbox" name="eula" checked={eula} onChange={(e) => setEula(e.target.checked)} />
            <span>
              Li e aceito a{" "}
              <a href="https://aka.ms/MinecraftEULA" target="_blank" rel="noreferrer">
                licença de uso do Minecraft (EULA)
              </a>
              .
            </span>
          </label>
          <p className="muted">
            Todo servidor de Minecraft precisa desse aceite, e o painel nunca marca por você. Sem ele, o
            servidor é instalado e o painel pede o aceite antes de ligar.
          </p>
        </div>

        {error && (
          <p className="notice notice-error" role="alert">
            <CircleAlert />
            {error.message}
          </p>
        )}

        <div className={styles.actions}>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={!chosen || !versions || memory === undefined || sending}
          >
            {sending ? "Criando…" : "Criar servidor"}
          </button>
          <Link href="/servidores" className="btn">
            Cancelar
          </Link>
        </div>
      </form>
    </>
  );
}
