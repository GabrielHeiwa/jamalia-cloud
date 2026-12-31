import { request } from "./http";
import type { Machine, NewMachine } from "./tipos";

const rota = (id: string) => `/machines/${encodeURIComponent(id)}`;

/** Máquinas pela API real (E1-06). */
export const maquinas = {
  async list() {
    return (await request<{ machines: Machine[] }>("/machines")).machines;
  },
  get: (id: string) => request<Machine>(rota(id)),
  /** O `wingsConfig` tem o token da máquina: vai só para o arquivo baixado, nunca para storage ou log. */
  create: (body: NewMachine) =>
    request<{ machine: Machine; wingsConfig: string }>("/machines", { method: "POST", body }),
  wingsConfig: (id: string) => request<string>(`${rota(id)}/wings-config`, { text: true }),
  /** E2-09: `null` volta para `<dataDir>/backups`. O `wingsConfig` novo segue a mesma regra do token. */
  setBackupDir: (id: string, backupDir: string | null) =>
    request<{ machine: Machine; wingsConfig: string }>(`${rota(id)}/backup-dir`, {
      method: "PUT",
      body: { backupDir },
    }),
};

/** Entrega o config.yml como download e solta o endereço temporário logo depois. */
export function baixarConfig(yaml: string) {
  const url = URL.createObjectURL(new Blob([yaml], { type: "text/yaml" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: "config.yml" });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
