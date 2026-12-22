CREATE TABLE "infra"."servers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"machine_id" uuid NOT NULL,
	"name" text NOT NULL,
	"minecraft_version" text NOT NULL,
	"paper_build" integer NOT NULL,
	"jar_url" text NOT NULL,
	"jar_sha256" text NOT NULL,
	"image" text NOT NULL,
	"memory_mb" integer NOT NULL,
	"port" integer NOT NULL,
	"state" text DEFAULT 'installing' NOT NULL,
	"eula_accepted_at" timestamp with time zone,
	"eula_accepted_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "servers_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "infra"."servers" ADD CONSTRAINT "servers_machine_id_machines_id_fk" FOREIGN KEY ("machine_id") REFERENCES "infra"."machines"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "infra"."servers" ADD CONSTRAINT "servers_eula_accepted_by_users_id_fk" FOREIGN KEY ("eula_accepted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "servers_machine_port" ON "infra"."servers" USING btree ("machine_id","port");