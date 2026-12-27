import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgSchema,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    username: text("username").notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    role: text("role", { enum: ["owner"] })
      .notNull()
      .default("owner"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // Garante no banco que existe no máximo um dono, mesmo com dois cadastros ao mesmo tempo.
  (table) => [uniqueIndex("users_single_owner").on(table.role).where(sql`role = 'owner'`)],
);

export const sessions = pgTable(
  "sessions",
  {
    /** SHA-256 do token do cookie; o token em si nunca é gravado. */
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("sessions_user_id_idx").on(table.userId)],
);

// Separe o inventário e os segredos das máquinas das tabelas públicas de login.
export const infra = pgSchema("infra");
export const machines = infra.table("machines", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  /** IP ou nome que os jogadores usam para entrar. */
  address: text("address").notNull(),
  /** Onde o painel encontra o Wings, e as portas dele. */
  wingsHost: text("wings_host").notNull(),
  wingsPort: integer("wings_port").notNull(),
  sftpPort: integer("sftp_port").notNull(),
  /** Pasta da máquina onde o Wings guarda dados e mundos. */
  dataDir: text("data_dir").notNull(),
  /** Parte pública do token: o Wings se identifica com "<tokenId>.<token>". */
  tokenId: text("token_id").notNull().unique(),
  /** Token cifrado com SECRET_KEY (AES-256-GCM); nunca fica em texto puro no banco. */
  tokenEncrypted: text("token_encrypted").notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  wingsVersion: text("wings_version"),
  memoryTotalMb: integer("memory_total_mb"),
  diskFreeMb: integer("disk_free_mb"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const serverStates = [
  "installing",
  "install_failed",
  "offline",
  "starting",
  "running",
  "stopping",
] as const;

export const servers = infra.table(
  "servers",
  {
    /** Também é o nome do container no Wings; precisa ser UUID v4. */
    id: uuid("id").primaryKey().defaultRandom(),
    machineId: uuid("machine_id")
      .notNull()
      .references(() => machines.id, { onDelete: "restrict" }),
    name: text("name").notNull().unique(),
    minecraftVersion: text("minecraft_version").notNull(),
    /** Build do Paper fixado na criação, com o SHA-256 que a instalação confere. */
    paperBuild: integer("paper_build").notNull(),
    jarUrl: text("jar_url").notNull(),
    jarSha256: text("jar_sha256").notNull(),
    /** Imagem do Java fixada por digest. */
    image: text("image").notNull(),
    memoryMb: integer("memory_mb").notNull(),
    /** Limites da revisão aplicada; null: vale o padrão da instalação. */
    cpuPercent: integer("cpu_percent"),
    diskMb: integer("disk_mb"),
    /** Última revisão que chegou ao servidor (E2-02); null antes da revisão 1. */
    appliedRevision: integer("applied_revision"),
    /** Revisão que espera a troca do jar terminar; a instalação avisa e ela vira a aplicada. */
    pendingRevision: integer("pending_revision"),
    /** Liga de novo quando a troca do jar terminar: o servidor estava ligado ao publicar. */
    startAfterInstall: boolean("start_after_install").notNull().default(false),
    port: integer("port").notNull(),
    /** Último estado que o Wings informou. */
    state: text("state", { enum: serverStates }).notNull().default("installing"),
    /** E1-08: só o dono aceita a EULA; sem aceite o servidor não liga. */
    eulaAcceptedAt: timestamp("eula_accepted_at", { withTimezone: true }),
    eulaAcceptedBy: uuid("eula_accepted_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("servers_machine_port").on(table.machineId, table.port)],
);

/** Plugin ou mod de uma revisão. Formato reservado: a lista fica vazia até o E2-10. */
export interface RevisionPlugin {
  name: string;
  version: string;
  source?: string;
  sha256?: string;
}

/** O que uma revisão guarda (E2-03). As senhas ficam fora, cifradas em `secrets`. */
export interface RevisionConfig {
  minecraftVersion: string;
  paperBuild: number;
  jarUrl: string;
  jarSha256: string;
  image: string;
  memoryMb: number;
  /** null: vale o limite padrão da instalação (GAME_CPU_PERCENT / GAME_DISK_MB). */
  cpuPercent: number | null;
  diskMb: number | null;
  /** Chaves do server.properties, sem senhas e sem as que o painel controla. */
  properties: Record<string, string>;
  plugins: RevisionPlugin[];
}

export const serverRevisions = infra.table(
  "server_revisions",
  {
    serverId: uuid("server_id")
      .notNull()
      .references(() => servers.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    config: jsonb("config").$type<RevisionConfig>().notNull(),
    /** Senhas do server.properties em JSON, cifradas com SECRET_KEY; null se não há nenhuma. */
    secretsEncrypted: text("secrets_encrypted"),
    /** Commit desta revisão no git de revisões do servidor. */
    commit: text("commit").notNull(),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    /** null na revisão 1 criada a partir do estado do servidor. */
    authorName: text("author_name"),
    note: text("note"),
    restoredFrom: integer("restored_from"),
    /** O efeito que o dono confirmou na prévia; aplicar de novo não passa dele sem nova confirmação. */
    confirmedNeeds: text("confirmed_needs").$type<"nothing" | "live" | "restart" | "reinstall">(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.serverId, table.number] })],
);

/** E2-01: o rascunho de cada servidor; salvar grava só aqui. */
export const serverDrafts = infra.table("server_drafts", {
  serverId: uuid("server_id")
    .primaryKey()
    .references(() => servers.id, { onDelete: "cascade" }),
  config: jsonb("config").$type<RevisionConfig>().notNull(),
  secretsEncrypted: text("secrets_encrypted"),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  /** Muda a cada gravação: a prévia do rascunho confere por ela, não pela hora. */
  version: uuid("version").notNull().defaultRandom(),
});
