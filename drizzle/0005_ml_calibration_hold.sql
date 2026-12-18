CREATE TABLE "ml_site_calibration_holds" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"model_family" text NOT NULL,
	"model_version" text NOT NULL,
	"held_at" timestamp (3) NOT NULL,
	"held_by" text
);
--> statement-breakpoint
ALTER TABLE "ml_site_calibration_holds" ADD CONSTRAINT "ml_site_calibration_holds_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX "ml_site_calibration_holds_tenant_model_key" ON "ml_site_calibration_holds" USING btree ("tenant_id","model_family","model_version");
