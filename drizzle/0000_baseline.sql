CREATE TABLE "agent_health" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"beacon_at" timestamp (3) NOT NULL,
	"received_at" timestamp (3) NOT NULL,
	"agent_version" text NOT NULL,
	"spool_bytes" bigint NOT NULL,
	"spool_dropped" bigint NOT NULL,
	"enrich_dropped" bigint NOT NULL,
	"loss_observed_at" timestamp (3),
	"rarity_applied" bigint DEFAULT 0 NOT NULL,
	"rarity_withheld" bigint DEFAULT 0 NOT NULL,
	"rarity_unapplied" bigint DEFAULT 0 NOT NULL,
	"watchdog_restarts" bigint DEFAULT 0 NOT NULL,
	"tamper_events" bigint DEFAULT 0 NOT NULL,
	"parent_image_evicted_live" bigint DEFAULT 0 NOT NULL,
	"parent_image_evicted_dead" bigint DEFAULT 0 NOT NULL,
	"ioc_indicators" bigint DEFAULT 0 NOT NULL,
	"ioc_findings" bigint DEFAULT 0 NOT NULL,
	"ioc_cooled_down" bigint DEFAULT 0 NOT NULL,
	"ioc_own_skipped" bigint DEFAULT 0 NOT NULL,
	"ioc_sibling_skipped" bigint DEFAULT 0 NOT NULL,
	"alerts_dropped" bigint DEFAULT 0 NOT NULL,
	"etw_pid_cache_evicted" bigint DEFAULT 0 NOT NULL,
	"etw_silo_evicted" bigint DEFAULT 0 NOT NULL,
	"etw_marks_dropped" bigint DEFAULT 0 NOT NULL,
	"etw_quarantine_unremembered" bigint DEFAULT 0 NOT NULL,
	"ring_dropped" bigint DEFAULT 0 NOT NULL,
	"exec_ring_dropped" bigint DEFAULT 0 NOT NULL,
	"reorder_late" bigint DEFAULT 0 NOT NULL,
	"reorder_forced" bigint DEFAULT 0 NOT NULL,
	"etw_cmdlines_from_creation" bigint DEFAULT 0 NOT NULL,
	"etw_cmdlines_lost" bigint DEFAULT 0 NOT NULL,
	"etw_creation_cmdlines_shed" bigint DEFAULT 0 NOT NULL,
	"sensors" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agents" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"enrollment_id" text NOT NULL,
	"hostname" text,
	"version" text,
	"ring" text DEFAULT 'prod' NOT NULL,
	"last_seen" timestamp (3) NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"action" text NOT NULL,
	"resource" text NOT NULL,
	"details" jsonb,
	"timestamp" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp (3),
	"refresh_token_expires_at" timestamp (3),
	"scope" text,
	"password" text,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_invitation" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"email" text NOT NULL,
	"role" text,
	"status" text NOT NULL,
	"expires_at" timestamp (3) NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"inviter_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_member" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_organization" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"logo" text,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"metadata" text
);
--> statement-breakpoint
CREATE TABLE "auth_session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp (3) NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	"active_organization_id" text
);
--> statement-breakpoint
CREATE TABLE "auth_user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp (3) NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "binary_releases" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"ring" text NOT NULL,
	"release_version" integer NOT NULL,
	"manifest_url" text NOT NULL,
	"manifest_sha256" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"released_at" timestamp (3) NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "case_narratives" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"case_id" text NOT NULL,
	"narrative" text NOT NULL,
	"citations" jsonb NOT NULL,
	"model" text NOT NULL,
	"provider" text NOT NULL,
	"prompt_version" integer NOT NULL,
	"generated_by" text NOT NULL,
	"generated_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cases" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"severity" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp (3) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "common_set_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"built_at" timestamp (3) NOT NULL,
	"hosts_covered" integer NOT NULL,
	"min_hosts" integer NOT NULL,
	"entry_count" integer NOT NULL,
	"sha256" text NOT NULL,
	"size" integer NOT NULL,
	"manifest" jsonb NOT NULL,
	"artifact" "bytea" NOT NULL,
	"updated_at" timestamp (3) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "content_releases" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"ring" text NOT NULL,
	"release_version" integer NOT NULL,
	"manifest_url" text NOT NULL,
	"manifest_sha256" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"released_at" timestamp (3) NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "corpus_samples" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"corpus_version_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"timestamp" timestamp (3) NOT NULL,
	"event_type" text NOT NULL,
	"event" jsonb NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "corpus_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"version" integer NOT NULL,
	"sample_count" integer NOT NULL,
	"export_url" text,
	"export_sha256" text,
	"status" text DEFAULT 'collecting' NOT NULL,
	"finalizing_since" timestamp (3),
	"collection_start" timestamp (3) NOT NULL,
	"collection_end" timestamp (3),
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "decoy_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"token_sha256" text NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"last_registered_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "detections" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"case_id" text,
	"fleet_case_id" text,
	"timestamp" timestamp (3) NOT NULL,
	"technique" text NOT NULL,
	"severity" text NOT NULL,
	"ingest_id" text,
	"ingest_payload_hash" text,
	"event" jsonb NOT NULL,
	"meta" jsonb NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fleet_case_entities" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"fleet_case_id" text NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fleet_cases" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"severity" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"agent_count" integer NOT NULL,
	"first_at" timestamp (3) NOT NULL,
	"last_at" timestamp (3) NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp (3) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hunt_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"hunt_id" text NOT NULL,
	"tenant_id" text NOT NULL,
	"started_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"finished_at" timestamp (3),
	"query_version" integer NOT NULL,
	"query" jsonb NOT NULL,
	"match_count" integer DEFAULT 0 NOT NULL,
	"new_match_count" integer DEFAULT 0 NOT NULL,
	"sample_detection_ids" jsonb NOT NULL,
	"error" text,
	"trigger" text NOT NULL,
	"sample_events" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"truncated" boolean DEFAULT false NOT NULL,
	"incomplete" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hunts" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"owner_id" text NOT NULL,
	"query" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"schedule_minutes" integer,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp (3) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ingest_stats" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"kind" text NOT NULL,
	"bucket" timestamp (3) NOT NULL,
	"received" integer DEFAULT 0 NOT NULL,
	"accepted" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"refused_4xx" integer DEFAULT 0 NOT NULL,
	"refused_5xx" integer DEFAULT 0 NOT NULL,
	"lag_sum_ms" bigint DEFAULT 0 NOT NULL,
	"lag_count" integer DEFAULT 0 NOT NULL,
	"lag_max_ms" bigint,
	"last_accepted_at" timestamp (3)
);
--> statement-breakpoint
CREATE TABLE "lake_batches" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"received_at" timestamp (3) NOT NULL,
	"events" jsonb NOT NULL,
	"event_count" integer NOT NULL,
	"flush_id" text,
	"archived_at" timestamp (3)
);
--> statement-breakpoint
CREATE TABLE "lake_compactions" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"date" text NOT NULL,
	"type" text NOT NULL,
	"run_id" text NOT NULL,
	"output_key" text NOT NULL,
	"input_keys" jsonb NOT NULL,
	"row_count" integer NOT NULL,
	"bytes_in" bigint NOT NULL,
	"bytes_out" bigint NOT NULL,
	"started_at" timestamp (3) NOT NULL,
	"completed_at" timestamp (3),
	"finished_how" text,
	"deleted_count" integer,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "lake_deletions" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"date" text NOT NULL,
	"object_count" integer NOT NULL,
	"bytes" bigint NOT NULL,
	"manifest_sha256" text NOT NULL,
	"run_id" text NOT NULL,
	"deleted_at" timestamp (3) NOT NULL,
	"completed_at" timestamp (3),
	"deleted_count" integer,
	"failed_count" integer,
	"arrived_during_deletion" integer,
	"error" text,
	"verified_empty" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_channels" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"kind" text DEFAULT 'webhook' NOT NULL,
	"host" text NOT NULL,
	"url_key_id" text NOT NULL,
	"url_sealed" text NOT NULL,
	"secret_key_id" text NOT NULL,
	"secret_sealed" text NOT NULL,
	"prev_secret_key_id" text,
	"prev_secret_sealed" text,
	"prev_secret_until" timestamp (3),
	"events" text[],
	"hunt_ids" text[],
	"status" text DEFAULT 'active' NOT NULL,
	"cooldown_seconds" integer DEFAULT 1800 NOT NULL,
	"last_status_code" integer,
	"last_error" text,
	"last_delivered_at" timestamp (3),
	"pause_count_from" timestamp (3),
	"created_by" text NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_states" (
	"channel_id" text NOT NULL,
	"subject" text NOT NULL,
	"state" text NOT NULL,
	"updated_at" timestamp (3) NOT NULL,
	CONSTRAINT "notification_states_pkey" PRIMARY KEY("channel_id","subject")
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"event" text NOT NULL,
	"subject" text NOT NULL,
	"seq" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"locked_until" timestamp (3),
	"lease_id" text,
	"last_attempt_at" timestamp (3),
	"delivered_at" timestamp (3),
	"failed_at" timestamp (3),
	"last_status" integer,
	"last_error" text,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prevalence_sightings" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"first_seen" timestamp (3) NOT NULL,
	"last_seen" timestamp (3) NOT NULL,
	"count" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenants" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"lake_retention_days" integer DEFAULT 90 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_health" ADD CONSTRAINT "agent_health_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "auth_account" ADD CONSTRAINT "auth_account_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "auth_invitation" ADD CONSTRAINT "auth_invitation_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."auth_organization"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "auth_invitation" ADD CONSTRAINT "auth_invitation_inviter_id_fkey" FOREIGN KEY ("inviter_id") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "auth_member" ADD CONSTRAINT "auth_member_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."auth_organization"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "auth_member" ADD CONSTRAINT "auth_member_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "auth_session" ADD CONSTRAINT "auth_session_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "binary_releases" ADD CONSTRAINT "binary_releases_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "case_narratives" ADD CONSTRAINT "case_narratives_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "case_narratives" ADD CONSTRAINT "case_narratives_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "common_set_snapshots" ADD CONSTRAINT "common_set_snapshots_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "content_releases" ADD CONSTRAINT "content_releases_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "corpus_samples" ADD CONSTRAINT "corpus_samples_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "corpus_samples" ADD CONSTRAINT "corpus_samples_corpus_version_id_fkey" FOREIGN KEY ("corpus_version_id") REFERENCES "public"."corpus_versions"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "corpus_versions" ADD CONSTRAINT "corpus_versions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "decoy_tokens" ADD CONSTRAINT "decoy_tokens_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "decoy_tokens" ADD CONSTRAINT "decoy_tokens_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "detections" ADD CONSTRAINT "detections_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "detections" ADD CONSTRAINT "detections_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE set null ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "detections" ADD CONSTRAINT "detections_fleet_case_id_fkey" FOREIGN KEY ("fleet_case_id") REFERENCES "public"."fleet_cases"("id") ON DELETE set null ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "fleet_case_entities" ADD CONSTRAINT "fleet_case_entities_fleet_case_id_fkey" FOREIGN KEY ("fleet_case_id") REFERENCES "public"."fleet_cases"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "fleet_cases" ADD CONSTRAINT "fleet_cases_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "hunt_runs" ADD CONSTRAINT "hunt_runs_hunt_id_fkey" FOREIGN KEY ("hunt_id") REFERENCES "public"."hunts"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "hunt_runs" ADD CONSTRAINT "hunt_runs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "hunts" ADD CONSTRAINT "hunts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "ingest_stats" ADD CONSTRAINT "ingest_stats_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "lake_batches" ADD CONSTRAINT "lake_batches_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "notification_states" ADD CONSTRAINT "notification_states_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "public"."notification_channels"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "public"."notification_channels"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "prevalence_sightings" ADD CONSTRAINT "prevalence_sightings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "agent_health_tenant_id_idx" ON "agent_health" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "agents_enrollment_id_idx" ON "agents" USING btree ("enrollment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agents_enrollment_id_key" ON "agents" USING btree ("enrollment_id");--> statement-breakpoint
CREATE INDEX "agents_tenant_id_last_seen_idx" ON "agents" USING btree ("tenant_id","last_seen");--> statement-breakpoint
CREATE INDEX "agents_tenant_id_ring_idx" ON "agents" USING btree ("tenant_id","ring");--> statement-breakpoint
CREATE INDEX "agents_tenant_id_ring_last_seen_idx" ON "agents" USING btree ("tenant_id","ring","last_seen");--> statement-breakpoint
CREATE INDEX "audit_logs_action_idx" ON "audit_logs" USING btree ("action");--> statement-breakpoint
CREATE INDEX "audit_logs_tenant_id_timestamp_idx" ON "audit_logs" USING btree ("tenant_id","timestamp");--> statement-breakpoint
CREATE INDEX "audit_logs_user_id_timestamp_idx" ON "audit_logs" USING btree ("user_id","timestamp");--> statement-breakpoint
CREATE INDEX "auth_account_user_id_idx" ON "auth_account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "auth_invitation_organization_id_idx" ON "auth_invitation" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "auth_member_organization_id_idx" ON "auth_member" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "auth_member_user_id_idx" ON "auth_member" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "auth_organization_slug_key" ON "auth_organization" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "auth_session_token_key" ON "auth_session" USING btree ("token");--> statement-breakpoint
CREATE INDEX "auth_session_user_id_idx" ON "auth_session" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "auth_user_email_key" ON "auth_user" USING btree ("email");--> statement-breakpoint
CREATE INDEX "auth_verification_identifier_idx" ON "auth_verification" USING btree ("identifier");--> statement-breakpoint
CREATE UNIQUE INDEX "binary_releases_tenant_id_ring_release_version_key" ON "binary_releases" USING btree ("tenant_id","ring","release_version");--> statement-breakpoint
CREATE INDEX "binary_releases_tenant_id_ring_status_idx" ON "binary_releases" USING btree ("tenant_id","ring","status");--> statement-breakpoint
CREATE INDEX "case_narratives_case_id_generated_at_idx" ON "case_narratives" USING btree ("case_id","generated_at");--> statement-breakpoint
CREATE INDEX "case_narratives_tenant_id_generated_at_idx" ON "case_narratives" USING btree ("tenant_id","generated_at");--> statement-breakpoint
CREATE INDEX "cases_severity_idx" ON "cases" USING btree ("severity");--> statement-breakpoint
CREATE INDEX "cases_tenant_id_status_created_at_idx" ON "cases" USING btree ("tenant_id","status","created_at");--> statement-breakpoint
CREATE INDEX "cases_tenant_id_updated_at_idx" ON "cases" USING btree ("tenant_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "common_set_snapshots_tenant_id_key" ON "common_set_snapshots" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "content_releases_tenant_id_ring_release_version_idx" ON "content_releases" USING btree ("tenant_id","ring","release_version");--> statement-breakpoint
CREATE UNIQUE INDEX "content_releases_tenant_id_ring_release_version_key" ON "content_releases" USING btree ("tenant_id","ring","release_version");--> statement-breakpoint
CREATE INDEX "content_releases_tenant_id_ring_status_idx" ON "content_releases" USING btree ("tenant_id","ring","status");--> statement-breakpoint
CREATE INDEX "corpus_samples_agent_id_timestamp_idx" ON "corpus_samples" USING btree ("agent_id","timestamp");--> statement-breakpoint
CREATE INDEX "corpus_samples_event_type_idx" ON "corpus_samples" USING btree ("event_type");--> statement-breakpoint
CREATE INDEX "corpus_samples_tenant_id_corpus_version_id_idx" ON "corpus_samples" USING btree ("tenant_id","corpus_version_id");--> statement-breakpoint
CREATE INDEX "corpus_versions_tenant_id_status_idx" ON "corpus_versions" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "corpus_versions_tenant_id_version_idx" ON "corpus_versions" USING btree ("tenant_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "corpus_versions_tenant_id_version_key" ON "corpus_versions" USING btree ("tenant_id","version");--> statement-breakpoint
CREATE INDEX "decoy_tokens_agent_id_idx" ON "decoy_tokens" USING btree ("agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "decoy_tokens_agent_id_token_sha256_key" ON "decoy_tokens" USING btree ("agent_id","token_sha256");--> statement-breakpoint
CREATE INDEX "decoy_tokens_tenant_id_idx" ON "decoy_tokens" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "decoy_tokens_token_sha256_idx" ON "decoy_tokens" USING btree ("token_sha256");--> statement-breakpoint
CREATE UNIQUE INDEX "detections_agent_id_ingest_id_key" ON "detections" USING btree ("agent_id","ingest_id");--> statement-breakpoint
CREATE INDEX "detections_agent_id_timestamp_idx" ON "detections" USING btree ("agent_id","timestamp");--> statement-breakpoint
CREATE INDEX "detections_case_id_idx" ON "detections" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "detections_fleet_case_id_idx" ON "detections" USING btree ("fleet_case_id");--> statement-breakpoint
CREATE INDEX "detections_technique_idx" ON "detections" USING btree ("technique");--> statement-breakpoint
CREATE INDEX "detections_tenant_id_timestamp_idx" ON "detections" USING btree ("tenant_id","timestamp");--> statement-breakpoint
CREATE INDEX "detections_tenant_id_updated_at_idx" ON "detections" USING btree ("tenant_id","updated_at");--> statement-breakpoint
CREATE INDEX "fleet_case_entities_fleet_case_id_idx" ON "fleet_case_entities" USING btree ("fleet_case_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fleet_case_entities_tenant_id_kind_key_key" ON "fleet_case_entities" USING btree ("tenant_id","kind","key");--> statement-breakpoint
CREATE INDEX "fleet_cases_tenant_id_status_created_at_idx" ON "fleet_cases" USING btree ("tenant_id","status","created_at");--> statement-breakpoint
CREATE INDEX "fleet_cases_tenant_id_updated_at_idx" ON "fleet_cases" USING btree ("tenant_id","updated_at");--> statement-breakpoint
CREATE INDEX "hunt_runs_hunt_id_started_at_idx" ON "hunt_runs" USING btree ("hunt_id","started_at");--> statement-breakpoint
CREATE INDEX "hunts_active_schedule_minutes_idx" ON "hunts" USING btree ("active","schedule_minutes");--> statement-breakpoint
CREATE INDEX "hunts_tenant_id_created_at_idx" ON "hunts" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ingest_stats_tenant_id_agent_id_kind_bucket_key" ON "ingest_stats" USING btree ("tenant_id","agent_id","kind","bucket");--> statement-breakpoint
CREATE INDEX "ingest_stats_tenant_id_bucket_idx" ON "ingest_stats" USING btree ("tenant_id","bucket");--> statement-breakpoint
CREATE INDEX "lake_batches_flush_id_idx" ON "lake_batches" USING btree ("flush_id");--> statement-breakpoint
CREATE INDEX "lake_batches_received_at_idx" ON "lake_batches" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "lake_compactions_tenant_id_date_type_completed_at_idx" ON "lake_compactions" USING btree ("tenant_id","date","type","completed_at");--> statement-breakpoint
CREATE INDEX "lake_deletions_tenant_id_date_idx" ON "lake_deletions" USING btree ("tenant_id","date");--> statement-breakpoint
CREATE INDEX "notification_channels_tenant_id_idx" ON "notification_channels" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_channel_id_subject_seq_key" ON "notifications" USING btree ("channel_id","subject","seq");--> statement-breakpoint
CREATE INDEX "notifications_delivered_at_failed_at_next_attempt_at_idx" ON "notifications" USING btree ("delivered_at","failed_at","next_attempt_at");--> statement-breakpoint
CREATE INDEX "notifications_tenant_id_created_at_idx" ON "notifications" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_tenant_id_last_attempt_at_idx" ON "notifications" USING btree ("tenant_id","last_attempt_at");--> statement-breakpoint
CREATE UNIQUE INDEX "prevalence_sightings_tenant_id_kind_key_agent_id_key" ON "prevalence_sightings" USING btree ("tenant_id","kind","key","agent_id");--> statement-breakpoint
CREATE INDEX "prevalence_sightings_tenant_id_kind_key_idx" ON "prevalence_sightings" USING btree ("tenant_id","kind","key");