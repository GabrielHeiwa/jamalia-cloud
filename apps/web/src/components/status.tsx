import type { Machine, ServerState } from "@/lib/api";

const SERVER: Record<ServerState, [string, string]> = {
  installing: ["Instalando", "status-busy"],
  install_failed: ["Falha na instalação", "status-bad"],
  // Parado até o dono agir: cinza, sem pulso.
  awaiting_eula: ["Aguardando EULA", "status-idle"],
  offline: ["Desligado", "status-idle"],
  starting: ["Ligando", "status-busy"],
  running: ["Ligado", "status-ok"],
  stopping: ["Desligando", "status-busy"],
};

const MACHINE: Record<Machine["status"], [string, string]> = {
  online: ["Respondendo", "status-ok"],
  offline: ["Sem resposta", "status-bad"],
};

export function ServerStatus({ state }: { state: ServerState }) {
  const [label, tone] = SERVER[state];
  return (
    <span className={`status ${tone}`} data-state={state}>
      {label}
    </span>
  );
}

export function MachineStatus({ status }: { status: Machine["status"] }) {
  const [label, tone] = MACHINE[status];
  return (
    <span className={`status ${tone}`} data-status={status}>
      {label}
    </span>
  );
}
