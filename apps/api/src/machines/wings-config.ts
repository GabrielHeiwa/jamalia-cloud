import type { Config } from "../config.js";
import type { machines } from "../db/schema.js";

type Machine = typeof machines.$inferSelect;

// Texto entre aspas no estilo JSON também é YAML válido e escapa qualquer caractere.
const quote = (value: string) => JSON.stringify(value);
export const trimDir = (path: string) => path.replace(/\/+$/, "");

/** A pasta dos backups da máquina (E2-09): a escolhida pelo dono ou `<dataDir>/backups`. */
export const backupDirOf = (machine: Machine) => machine.backupDir ?? `${trimDir(machine.dataDir)}/backups`;

/**
 * Monta o config.yml do Wings para uma máquina. Tem o token em texto puro: só vai para o
 * dono logado e para o arquivo na própria máquina.
 *
 * As pastas ficam dentro de `dataDir`, menos a dos backups quando o dono escolhe outra. Todas
 * precisam ter o mesmo caminho dentro e fora do container do Wings: é por esse caminho que o
 * Docker monta os dados nos servidores de jogo.
 */
export function wingsConfigYaml(machine: Machine, token: string, config: Config): string {
  const dir = trimDir(machine.dataDir);
  return [
    `# Configuração do Wings da máquina ${quote(machine.name)}, gerada pelo Jamalia Cloud.`,
    "# Tem o token secreto da máquina: guarde só nela e nunca no git.",
    "debug: false",
    `uuid: ${quote(machine.id)}`,
    `token_id: ${quote(machine.tokenId)}`,
    `token: ${quote(token)}`,
    "api:",
    '  host: "0.0.0.0"',
    `  port: ${machine.wingsPort}`,
    "  ssl:",
    "    enabled: false",
    "system:",
    `  root_directory: ${quote(dir)}`,
    `  log_directory: ${quote(`${dir}/logs`)}`,
    `  data: ${quote(`${dir}/volumes`)}`,
    `  archive_directory: ${quote(`${dir}/archives`)}`,
    `  backup_directory: ${quote(backupDirOf(machine))}`,
    `  tmp_directory: ${quote(`${dir}/tmp`)}`,
    "  enable_log_rotate: false",
    "  user:",
    "    passwd:",
    `      directory: ${quote(`${dir}/passwd`)}`,
    "  machine_id:",
    `    directory: ${quote(`${dir}/machine-id`)}`,
    "  sftp:",
    `    bind_port: ${machine.sftpPort}`,
    "docker:",
    "  network:",
    `    name: ${quote(config.wingsNetwork)}`,
    `    network_mode: ${quote(config.wingsNetwork)}`,
    `remote: ${quote(config.wingsPanelUrl)}`,
    "",
  ].join("\n");
}
