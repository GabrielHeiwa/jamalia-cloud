import { sql } from "drizzle-orm";
import { index, integer, pgSchema, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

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
