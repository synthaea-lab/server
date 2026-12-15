CREATE TABLE "ml_score_samples" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"host_id" text NOT NULL,
	"model_family" text NOT NULL,
	"model_version" text NOT NULL,
	"pid" integer NOT NULL,
	"generation" bigint,
	"score" double precision NOT NULL,
	"observed_at" timestamp (3) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ml_site_thresholds" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"model_family" text NOT NULL,
	"model_version" text NOT NULL,
	"threshold" double precision NOT NULL,
	"process_count" integer NOT NULL,
	"hosts_covered" integer NOT NULL,
	"calibrated_at" timestamp (3) NOT NULL,
	"manifest" jsonb NOT NULL,
	"updated_at" timestamp (3) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ml_score_samples" ADD CONSTRAINT "ml_score_samples_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "ml_site_thresholds" ADD CONSTRAINT "ml_site_thresholds_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "ml_score_samples_tenant_model_observed_idx" ON "ml_score_samples" USING btree ("tenant_id","model_family","model_version","observed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ml_score_samples_observed_at_idx" ON "ml_score_samples" USING btree ("observed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ml_site_thresholds_tenant_model_key" ON "ml_site_thresholds" USING btree ("tenant_id","model_family","model_version");