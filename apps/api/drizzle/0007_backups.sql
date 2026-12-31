CREATE TABLE "infra"."server_backups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"server_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"weekly" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'creating' NOT NULL,
	"failure" text,
	"revision" integer,
	"minecraft_version" text NOT NULL,
	"paper_build" integer NOT NULL,
	"jar_sha256" text NOT NULL,
	"size_bytes" bigint,
	"checksum" text,
	"save_paused" boolean DEFAULT false NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"restore_status" text,
	"restore_started_at" timestamp with time zone,
	"restore_finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "infra"."server_backups" ADD CONSTRAINT "server_backups_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "infra"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "server_backups_server" ON "infra"."server_backups" USING btree ("server_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "server_backups_one_creating" ON "infra"."server_backups" USING btree ("server_id") WHERE status = 'creating';--> statement-breakpoint
CREATE UNIQUE INDEX "server_backups_one_restoring" ON "infra"."server_backups" USING btree ("server_id") WHERE restore_status = 'restoring';