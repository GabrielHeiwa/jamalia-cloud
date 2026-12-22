"use client";

import { CircleAlert, CircleCheck, Download } from "lucide-react";
import Link from "next/link";
import { type ComponentProps, type FormEvent, useState } from "react";
import { ApiError, baixarConfig, type Machine, maquinas } from "@/lib/api";
import form from "../../servidores/novo/novo.module.css";
import tela from "../../tela.module.css";
import styles from "../maquina.module.css";

const HOST = { maxLength: 253, pattern: "[A-Za-z0-9.:\\-]+" };
const PORTA = { type: "number", min: 1, max: 65535 };

function Campo({
  id,
  label,
  hint,
  ...input
}: { id: string; label: string; hint?: string } & ComponentProps<"input">) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} name={id} className="input mono" required {...input} />
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

// E1-06: cadastra a máquina e entrega o config.yml do Wings. O arquivo tem o token: só fica na memória desta tela.
export default function NovaMaquinaPage() {
  const [error, setError] = useState<ApiError>();
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState<{ machine: Machine; wingsConfig: string }>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (name: string) => String(data.get(name)).trim();
    const body = {
      name: text("name"),
      address: text("address"),
      wingsHost: text("wingsHost"),
      wingsPort: Number(data.get("wingsPort")),
      sftpPort: Number(data.get("sftpPort")),
      dataDir: text("dataDir"),
    };
    if (body.wingsPort === body.sftpPort) {
      return setError(new ApiError(400, "dados_invalidos", "Use portas diferentes para o Wings e o SFTP."));
    }
    setSending(true);
    setError(undefined);
    try {
      setDone(await maquinas.create(body));
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, "erro_desconhecido", "Algo deu errado."));
    } finally {
      setSending(false);
    }
  }

  if (done) {
    const { machine, wingsConfig } = done;
    return (
      <>
        <title>Máquina cadastrada · Jamalia Cloud</title>
        <div className={tela.header}>
          <div>
            <h1>Ligue o Wings em {machine.name}</h1>
            <p className="muted">Falta só subir o Wings com este arquivo. Ele guarda a senha da máquina.</p>
          </div>
        </div>
        <section className={`panel ${styles.passos}`} aria-label="Próximos passos">
          <p className="notice notice-info">
            <CircleCheck />
            Máquina cadastrada. Ela aparece como sem resposta até o Wings ligar.
          </p>
          <ol>
            <li>
              <span>
                Baixe o arquivo e salve como <code className="mono">{machine.dataDir}/config.yml</code>. Trate
                como senha: não mande para ninguém.
              </span>
              <button type="button" className="btn btn-primary" onClick={() => baixarConfig(wingsConfig)}>
                <Download />
                Baixar config.yml
              </button>
            </li>
            <li>
              <span>Na pasta do Jamalia Cloud, suba o Wings:</span>
              <code className="mono">docker compose -f docker-compose.wings.yml up -d</code>
            </li>
            <li>Em até 10 segundos a máquina passa a aparecer como respondendo.</li>
          </ol>
          <div className={form.actions}>
            <Link href={`/maquinas/${machine.id}`} className="btn">
              Ver a máquina
            </Link>
          </div>
        </section>
      </>
    );
  }

  return (
    <>
      <title>Cadastrar máquina · Jamalia Cloud</title>
      <div className={tela.header}>
        <div>
          <h1>Cadastrar máquina</h1>
          <p className="muted">
            Um computador Linux com Docker, onde o Wings vai ligar os servidores de jogo.
          </p>
        </div>
      </div>

      <form className={`panel ${form.form}`} onSubmit={submit}>
        <Campo
          id="name"
          label="Nome"
          className="input"
          maxLength={64}
          placeholder="PC de casa"
          aria-invalid={error?.code === "maquina_ja_existe"}
        />
        <Campo
          id="address"
          label="Endereço para jogar"
          hint="IP ou nome que os amigos usam para entrar nos servidores desta máquina."
          {...HOST}
          placeholder="203.0.113.10"
        />
        <div className={form.row}>
          <Campo id="wingsHost" label="Endereço do Wings" {...HOST} defaultValue="jamalia-wings" />
          <Campo id="wingsPort" label="Porta do Wings" {...PORTA} defaultValue={8140} />
          <Campo id="sftpPort" label="Porta do SFTP" {...PORTA} defaultValue={2022} />
        </div>
        <p className="hint muted">
          O Wings roda ao lado do painel: o endereço é o prefixo da instalação seguido de -wings.
        </p>
        <Campo
          id="dataDir"
          label="Pasta dos dados"
          hint="Caminho completo, sem espaços. Os mundos e o config.yml ficam aqui."
          maxLength={200}
          pattern="(\/[A-Za-z0-9_][A-Za-z0-9._\-]*)+\/?"
          placeholder="/home/voce/jamalia-wings"
        />

        {error && (
          <p className="notice notice-error" role="alert">
            <CircleAlert />
            {error.message}
          </p>
        )}

        <div className={form.actions}>
          <button type="submit" className="btn btn-primary" disabled={sending}>
            {sending ? "Cadastrando…" : "Cadastrar máquina"}
          </button>
          <Link href="/maquinas" className="btn">
            Cancelar
          </Link>
        </div>
      </form>
    </>
  );
}
