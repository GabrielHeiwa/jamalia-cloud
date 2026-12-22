// Tipos copiados do contrato docs/api/openapi.yaml (etapa 1). Mudou o contrato? Mude aqui também.

export interface User {
  id: string;
  username: string;
  role: "owner";
}

export interface Machine {
  id: string;
  name: string;
  /** IP ou nome usado pelos jogadores. */
  address: string;
  /** "online" = o Wings respondeu ao painel nos últimos 30 s. */
  status: "online" | "offline";
  lastSeenAt?: string | null;
  /** Vêm do Wings: ficam nulos até ele responder pela primeira vez. */
  wingsVersion?: string | null;
  memoryTotalMb?: number | null;
  memoryReservedMb?: number;
  diskFreeMb?: number | null;
  serverCount?: number;
  wingsHost?: string;
  wingsPort?: number;
  sftpPort?: number;
  dataDir?: string;
}

export type NewMachine = Required<
  Pick<Machine, "name" | "address" | "wingsHost" | "wingsPort" | "sftpPort" | "dataDir">
>;

export type ServerState = "installing" | "install_failed" | "offline" | "starting" | "running" | "stopping";

export interface Server {
  id: string;
  name: string;
  machineId: string;
  game?: "minecraft-java";
  flavor?: "paper";
  minecraftVersion: string;
  memoryMb: number;
  port: number;
  /** O que os amigos colam no jogo, ex.: 203.0.113.10:25565. */
  joinAddress?: string;
  state: ServerState;
  createdAt?: string;
}

export interface MinecraftVersion {
  version: string;
  javaVersion: number;
}

export interface NewServer {
  machineId: string;
  name: string;
  minecraftVersion: string;
  memoryMb: number;
  port: number;
  eulaAccepted: boolean;
}

export type PowerAction = "start" | "stop" | "restart";

/** O que as telas usam da API, além do login. Implementado pela API real e pela simulada. */
export interface ResourcesApi {
  listMachines(): Promise<Machine[]>;
  listVersions(): Promise<MinecraftVersion[]>;
  listServers(): Promise<Server[]>;
  getServer(id: string): Promise<Server>;
  createServer(body: NewServer): Promise<Server>;
  power(id: string, action: PowerAction): Promise<void>;
  /** G-06: `confirm` é o nome que o dono digitou; a API recusa com 422 se não for igual. */
  deleteServer(id: string, confirm: string): Promise<void>;
}
