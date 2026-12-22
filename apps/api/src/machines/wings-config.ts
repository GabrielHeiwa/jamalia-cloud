import type { Config } from "../config.js";
import type { machines } from "../db/schema.js";
import { wingsUsesTls } from "./monitor.js";

type Machine = typeof machines.$inferSelect;

// Texto entre aspas no estilo JSON também é YAML válido e escapa qualquer caractere.
const quote = (value: string) => JSON.stringify(value);

/**
 * Endereço do painel para o Wings: o interno para o Wings desta máquina e o HTTPS da rede local
 * para o de outra máquina. Vai no config.yml e na origem do console.
 */
export function panelUrlForWings(machine: Pick<Machine, "wingsHost">, config: Config): string {
  return wingsUsesTls(machine.wingsHost) && config.panelPublicUrl
    ? config.panelPublicUrl
    : config.wingsPanelUrl;
}

/**
 * Monta o config.yml do Wings para uma máquina. Tem o token em texto puro: só vai para o
 * dono logado e para o arquivo na própria máquina.
 *
 * O Wings de outra máquina atende em HTTPS com o certificado que o script de instalação gera em
 * `<dataDir>/tls`, assinado pela CA da instalação.
 *
 * As pastas ficam todas dentro de `dataDir`, que precisa ter o mesmo caminho dentro e fora
 * do container do Wings: é por esse caminho que o Docker monta os dados nos servidores de jogo.
 */
export function wingsConfigYaml(machine: Machine, token: string, config: Config): string {
  const dir = machine.dataDir.replace(/\/+$/, "");
  const tls = wingsUsesTls(machine.wingsHost)
    ? [
        "    enabled: true",
        `    cert: ${quote(`${dir}/tls/wings.crt`)}`,
        `    key: ${quote(`${dir}/tls/wings.key`)}`,
      ]
    : ["    enabled: false"];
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
    ...tls,
    "system:",
    `  root_directory: ${quote(dir)}`,
    `  log_directory: ${quote(`${dir}/logs`)}`,
    `  data: ${quote(`${dir}/volumes`)}`,
    `  archive_directory: ${quote(`${dir}/archives`)}`,
    `  backup_directory: ${quote(`${dir}/backups`)}`,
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
    `remote: ${quote(panelUrlForWings(machine, config))}`,
    "",
  ].join("\n");
}
