ALTER TABLE "agent_health" ADD COLUMN "web_shell_pending_overflow" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_health" ADD COLUMN "web_shell_requests_evicted" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_health" ADD COLUMN "web_shell_late_window_expired" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_health" ADD COLUMN "udp_send_repeats_suppressed" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_health" ADD COLUMN "udp_send_flows_evicted" bigint DEFAULT 0 NOT NULL;