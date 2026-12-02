CREATE TABLE "enrollment_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"ring" text DEFAULT 'prod' NOT NULL,
	"label" text,
	"max_uses" integer NOT NULL,
	"used_count" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp (3) NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"revoked_at" timestamp (3)
);
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "cert_serial" text;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "cert_fingerprint" text;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "cert_issued_at" timestamp (3);--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "cert_not_after" timestamp (3);--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "cert_status" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "enrollment_tokens" ADD CONSTRAINT "enrollment_tokens_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX "enrollment_tokens_token_hash_key" ON "enrollment_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "enrollment_tokens_tenant_id_idx" ON "enrollment_tokens" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agents_cert_fingerprint_key" ON "agents" USING btree ("cert_fingerprint");