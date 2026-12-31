"use client";

import { CircleAlert, CircleCheck, Download } from "lucide-react";
import { type FormEvent, useState } from "react";
import { ApiError, baixarConfig, type Machine, maquinas } from "@/lib/api";
import styles from "../maquina.module.css";

// O mesmo formato que a API aceita em PUT /machines/{id}/backup-dir.
const CAMINHO = /^(\/[A-Za-z0-9_][A-Za-z0-9._-]*)+\/?$/;
const semBarra = (p: string) => p.replace(/\/+$/, "") || "/";
const WINGS = "docker compose -f docker-compose.wings.yml";

interface Troca {
  de: string;
  para: string;
  padrao: boolean;
  /** Tem o token da máquina: fica só na memória desta tela, até o dono fechar os passos. */
  wingsConfig: string;
}

// E2-09: escolhe onde o Wings guarda os backups e mostra o que fazer na máquina depois.
export function PastaBackups({ machine, onSaved }: { machine: Machine; onSaved: () => void }) {
  const dados = machine.dataDir ? semBarra(machine.dataDir) : "";
  const padrao = `${dados}/backups`;
  const atual = machine.backupDir ? semBarra(machine.backupDir) : padrao;
  const [nova, setNova] = useState("");
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [troca, setTroca] = useState<Troca>();

  async function trocar(destino: string | null) {
    setErro("");
    setSalvando(true);
    try {
      const { machine: salva, wingsConfig } = await maquinas.setBackupDir(machine.id, destino);
      const para = salva.backupDir ? semBarra(salva.backupDir) : padrao;
      setTroca({ de: atual, para, padrao: !salva.backupDir, wingsConfig });
      setNova("");
      onSaved();
    } catch (err) {
      setErro(err instanceof ApiError ? err.message : "Não foi possível trocar a pasta.");
    } finally {
      setSalvando(false);
    }
  }

  function enviar(event: FormEvent) {
    event.preventDefault();
    const pasta = nova.trim();
    if (!CAMINHO.test(pasta) || pasta.length > 200) {
      setErro(
        "Use o caminho completo, começando com /, sem espaços nem acentos. Exemplo: /mnt/d/jamalia-backups.",
      );
      return;
    }
    if (semBarra(pasta) === atual) {
      setErro("Os backups já ficam nessa pasta.");
      return;
    }
    void trocar(pasta);
  }

  return (
    <section className={`panel ${styles.pasta}`} aria-labelledby="pasta-backups">
      <div>
        <h2 id="pasta-backups">Pasta dos backups</h2>
        <p className="muted">
          Os backups do mundo ficam em <code className="mono">{atual}</code>
          {machine.backupDir ? "." : " (o padrão, dentro da pasta do Wings)."}
        </p>
      </div>

      {troca ? (
        <div className={styles.passos}>
          <p className="notice notice-info" role="status">
            <CircleCheck />
            {troca.padrao
              ? "Pasta trocada para o padrão. Falta o Wings voltar a usar essa pasta:"
              : `Pasta trocada para ${troca.para}. Falta o Wings passar a usar essa pasta:`}
          </p>
          <ol>
            <li>
              <span>
                Baixe o config.yml novo e salve no lugar do antigo, em{" "}
                <code className="mono">{dados}/config.yml</code>. Trate como senha.
              </span>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => baixarConfig(troca.wingsConfig)}
              >
                <Download />
                Baixar config.yml
              </button>
            </li>
            <li>
              {troca.padrao ? (
                <span>
                  No <code className="mono">.env</code> do Jamalia Cloud, apague a linha{" "}
                  <code className="mono">JAMALIA_BACKUP_DIR</code>.
                </span>
              ) : (
                <>
                  <span>
                    No <code className="mono">.env</code> do Jamalia Cloud, ponha a pasta nova (o mesmo
                    caminho dentro e fora do container):
                  </span>
                  <code className="mono">JAMALIA_BACKUP_DIR={troca.para}</code>
                </>
              )}
            </li>
            <li>
              <span>
                Na pasta do Jamalia Cloud, pare o Wings, leve os backups para a pasta nova e ligue de novo.
                Backups que ficarem na pasta antiga aparecem na lista, mas não restauram.
              </span>
              <code className="mono">{WINGS} down</code>
              <code className="mono">mkdir -p {troca.para}</code>
              <code className="mono">
                mv {troca.de}/* {troca.para}/
              </code>
              <code className="mono">{WINGS} up -d</code>
            </li>
          </ol>
          <div>
            <button type="button" className="btn" onClick={() => setTroca(undefined)}>
              Pronto
            </button>
          </div>
        </div>
      ) : (
        <form className={styles.trocar} onSubmit={enviar} noValidate>
          <div className="field">
            <label htmlFor="pasta-nova">Pasta nova</label>
            <input
              id="pasta-nova"
              className="input mono"
              value={nova}
              onChange={(e) => setNova(e.target.value)}
              placeholder="/mnt/d/jamalia-backups"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={erro ? true : undefined}
              aria-describedby={erro ? "pasta-erro pasta-dica" : "pasta-dica"}
            />
            <span id="pasta-dica" className="hint">
              Fora da pasta do Wings. No WSL, o disco D: do Windows fica em /mnt/d.
            </span>
          </div>
          <div className={styles.botoes}>
            <button type="submit" className="btn btn-primary" disabled={salvando}>
              {salvando ? "Trocando…" : "Trocar a pasta"}
            </button>
            {machine.backupDir && (
              <button type="button" className="btn" disabled={salvando} onClick={() => void trocar(null)}>
                Voltar ao padrão
              </button>
            )}
          </div>
          {erro && (
            <p id="pasta-erro" className="notice notice-error" role="alert">
              <CircleAlert />
              {erro}
            </p>
          )}
        </form>
      )}
    </section>
  );
}
