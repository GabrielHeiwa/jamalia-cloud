CREATE TABLE "infra"."server_drafts" (
	"server_id" uuid PRIMARY KEY NOT NULL,
	"config" jsonb NOT NULL,
	"secrets_encrypted" text,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "infra"."server_revisions" (
	"server_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"config" jsonb NOT NULL,
	"secrets_encrypted" text,
	"commit" text NOT NULL,
	"author_id" uuid,
	"author_name" text,
	"note" text,
	"restored_from" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "server_revisions_server_id_number_pk" PRIMARY KEY("server_id","number")
);
--> statement-breakpoint
ALTER TABLE "infra"."servers" ADD COLUMN "cpu_percent" integer;--> statement-breakpoint
ALTER TABLE "infra"."servers" ADD COLUMN "disk_mb" integer;--> statement-breakpoint
ALTER TABLE "infra"."servers" ADD COLUMN "applied_revision" integer;--> statement-breakpoint
ALTER TABLE "infra"."server_drafts" ADD CONSTRAINT "server_drafts_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "infra"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "infra"."server_revisions" ADD CONSTRAINT "server_revisions_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "infra"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "infra"."server_revisions" ADD CONSTRAINT "server_revisions_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;