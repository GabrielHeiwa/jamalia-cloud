"use client";

import { CircleAlert, Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { ServerState } from "@/lib/api";
import { Ferramenta } from "../ferramenta";
import styles from "../servidor.module.css";
import { conectar } from "./canal";

function Console({ id }: { id: string }) {
  const router = useRouter();
  const canal = useRef<ReturnType<typeof conectar> | null>(null);
  const [status, setStatus] = useState("Conectando…");
  const [state, setState] = useState<ServerState>();
  const [stats, setStats] = useState("");
  const [erro, setErro] = useState("");
  const [command, setCommand] = useState("");
  const [lines, setLines] = useState<{ key: number; time: string; text: string }[]>([]);
  const log = useRef<HTMLDivElement>(null);
  const seguir = useRef(true);
  // Onde o próprio painel deixou a rolagem: o evento de rolagem chega atrasado e, numa rajada de
  // linhas, o fim já andou. Só para de seguir quando a pessoa sobe acima desse ponto.
  const alvo = useRef(0);
  useEffect(() => {
    let key = 0;
    const connection = conectar(id, {
      status(message) {
        setStatus(message);
        if (message) {
          setState(undefined);
          setStats("");
        } else {
          setErro("");
          setLines([]);
          seguir.current = true;
        }
      },
      entrar: () => router.replace("/entrar"),
      receber(frame) {
        switch (frame.type) {
          case "log": {
            const item = {
              key: key++,
              time: new Date(frame.at).toLocaleTimeString("pt-BR"),
              text: frame.line,
            };
            setLines((prev) => [...prev.slice(-499), item]);
            break;
          }
          case "state":
            setState(frame.state);
            break;
          case "error":
            setErro(frame.message);
            break;
          case "stats":
            setStats(
              `CPU ${Number(frame.cpuPercent).toFixed(1)}% · ${Number(frame.memoryMb)} MB${frame.players == null ? "" : ` · Jogadores: ${Number(frame.players)}`}`,
            );
            break;
        }
      },
    });
    canal.current = connection;
    return () => connection.fechar();
  }, [id, router]);
  const last = lines.at(-1);
  useEffect(() => {
    const el = log.current;
    if (!last || !seguir.current || !el) return;
    el.scrollTop = el.scrollHeight;
    alvo.current = el.scrollTop;
  }, [last]);
  const pronto = !status && state === "running";
  return (
    <section className={`panel ${styles.join}`} aria-label="Console">
      <div className={styles.row}>
        <h2>Console</h2>
        <span role="status" className={`status ${status ? "status-idle" : "status-ok"}`}>
          {status || "Ao vivo"}
        </span>
      </div>
      <div
        className={`mono ${styles.log}`}
        role="log"
        aria-label="Mensagens do servidor"
        ref={log}
        onScroll={(e) => {
          const el = e.currentTarget;
          seguir.current =
            el.scrollTop >= alvo.current - 2 || el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {!last && <span className="muted">Aguardando mensagens…</span>}
        {lines.map((item) => (
          <div key={item.key}>
            <time>{item.time}</time>
            {item.text}
          </div>
        ))}
      </div>
      {erro && (
        <div className="notice notice-error" role="alert">
          <CircleAlert />
          {erro}
        </div>
      )}
      <form
        className="field"
        onSubmit={(e) => {
          e.preventDefault();
          if (!pronto || !command.trim()) return;
          if (canal.current?.enviar(command.trim())) {
            setErro("");
            setCommand("");
          } else setErro("Comando não enviado. Aguarde a conexão e tente de novo.");
        }}
      >
        <div className={styles.row}>
          <label htmlFor="comando">Comando</label>
          <span className="hint num">{pronto ? stats : "Só com o servidor ligado e conectado."}</span>
        </div>
        <div className={styles.command}>
          <input
            id="comando"
            className="input"
            placeholder="Exemplo: list"
            autoComplete="off"
            maxLength={1000}
            value={command}
            onChange={(e) => setCommand(e.target.value)}
          />
          <button type="submit" className="btn btn-primary" disabled={!pronto || !command.trim()}>
            <Send />
            Enviar
          </button>
        </div>
      </form>
    </section>
  );
}

export default function ConsolePage() {
  return <Ferramenta>{(server) => <Console key={server.id} id={server.id} />}</Ferramenta>;
}
