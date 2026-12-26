ALTER TABLE "infra"."servers" ADD COLUMN "pending_revision" integer;--> statement-breakpoint
ALTER TABLE "infra"."servers" ADD COLUMN "start_after_install" boolean DEFAULT false NOT NULL;