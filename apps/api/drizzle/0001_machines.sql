CREATE SCHEMA "infra";
--> statement-breakpoint
CREATE TABLE "infra"."machines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"address" text NOT NULL,
	"wings_host" text NOT NULL,
	"wings_port" integer NOT NULL,
	"sftp_port" integer NOT NULL,
	"data_dir" text NOT NULL,
	"token_id" text NOT NULL,
	"token_encrypted" text NOT NULL,
	"last_seen_at" timestamp with time zone,
	"wings_version" text,
	"memory_total_mb" integer,
	"disk_free_mb" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "machines_name_unique" UNIQUE("name"),
	CONSTRAINT "machines_token_id_unique" UNIQUE("token_id")
);
