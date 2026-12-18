/**
 * The database schema. Generated with `drizzle-kit pull` from
 * the schema Prisma created, so every table, column, index and constraint name is the one already
 * in every database; then three things Prisma did in its client were made explicit here:
 *
 * - uuid primary keys: Prisma generated them client-side (`@default(uuid())`), the database has
 *   no default, so `$defaultFn(randomUUID)`;
 * - `updated_at`: Prisma set it on every write (`@updatedAt`), so `$onUpdate`, and `$defaultFn` on
 *   the columns with no database default;
 * - timestamps read as `Date` and 64-bit counters as `bigint`, as Prisma returned them.
 *
 * The baseline migration under `drizzle/` is this schema; change the schema here and generate a
 * migration (`npm run db:generate`), never by hand in a database.
 */
import { randomUUID } from "node:crypto";
import {
  customType,
  pgTable,
  index,
  foreignKey,
  text,
  timestamp,
  bigint,
  doublePrecision,
  jsonb,
  uniqueIndex,
  integer,
  boolean,
  primaryKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/** PostgreSQL `bytea`, read and written as a `Buffer`, as Prisma's `Bytes` was. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

export const agentHealth = pgTable(
  "agent_health",
  {
    agentId: text("agent_id").primaryKey().notNull(),
    tenantId: text("tenant_id").notNull(),
    beaconAt: timestamp("beacon_at", { precision: 3, mode: "date" }).notNull(),
    receivedAt: timestamp("received_at", { precision: 3, mode: "date" }).notNull(),
    agentVersion: text("agent_version").notNull(),
    spoolBytes: bigint("spool_bytes", { mode: "bigint" }).notNull(),
    spoolDropped: bigint("spool_dropped", { mode: "bigint" }).notNull(),
    enrichDropped: bigint("enrich_dropped", { mode: "bigint" }).notNull(),
    lossObservedAt: timestamp("loss_observed_at", { precision: 3, mode: "date" }),
    rarityApplied: bigint("rarity_applied", { mode: "bigint" }).default(sql`0`).notNull(),
    rarityWithheld: bigint("rarity_withheld", { mode: "bigint" }).default(sql`0`).notNull(),
    rarityUnapplied: bigint("rarity_unapplied", { mode: "bigint" }).default(sql`0`).notNull(),
    watchdogRestarts: bigint("watchdog_restarts", { mode: "bigint" }).default(sql`0`).notNull(),
    tamperEvents: bigint("tamper_events", { mode: "bigint" }).default(sql`0`).notNull(),
    parentImageEvictedLive: bigint("parent_image_evicted_live", { mode: "bigint" }).default(sql`0`).notNull(),
    parentImageEvictedDead: bigint("parent_image_evicted_dead", { mode: "bigint" }).default(sql`0`).notNull(),
    iocIndicators: bigint("ioc_indicators", { mode: "bigint" }).default(sql`0`).notNull(),
    iocFindings: bigint("ioc_findings", { mode: "bigint" }).default(sql`0`).notNull(),
    iocCooledDown: bigint("ioc_cooled_down", { mode: "bigint" }).default(sql`0`).notNull(),
    iocOwnSkipped: bigint("ioc_own_skipped", { mode: "bigint" }).default(sql`0`).notNull(),
    iocSiblingSkipped: bigint("ioc_sibling_skipped", { mode: "bigint" }).default(sql`0`).notNull(),
    alertsDropped: bigint("alerts_dropped", { mode: "bigint" }).default(sql`0`).notNull(),
    etwPidCacheEvicted: bigint("etw_pid_cache_evicted", { mode: "bigint" }).default(sql`0`).notNull(),
    etwSiloEvicted: bigint("etw_silo_evicted", { mode: "bigint" }).default(sql`0`).notNull(),
    etwMarksDropped: bigint("etw_marks_dropped", { mode: "bigint" }).default(sql`0`).notNull(),
    etwQuarantineUnremembered: bigint("etw_quarantine_unremembered", { mode: "bigint" }).default(sql`0`).notNull(),
    ringDropped: bigint("ring_dropped", { mode: "bigint" }).default(sql`0`).notNull(),
    execRingDropped: bigint("exec_ring_dropped", { mode: "bigint" }).default(sql`0`).notNull(),
    reorderLate: bigint("reorder_late", { mode: "bigint" }).default(sql`0`).notNull(),
    reorderForced: bigint("reorder_forced", { mode: "bigint" }).default(sql`0`).notNull(),
    etwCmdlinesFromCreation: bigint("etw_cmdlines_from_creation", { mode: "bigint" }).default(sql`0`).notNull(),
    etwCmdlinesLost: bigint("etw_cmdlines_lost", { mode: "bigint" }).default(sql`0`).notNull(),
    etwCreationCmdlinesShed: bigint("etw_creation_cmdlines_shed", { mode: "bigint" }).default(sql`0`).notNull(),
    webShellPendingOverflow: bigint("web_shell_pending_overflow", { mode: "bigint" }).default(sql`0`).notNull(),
    webShellRequestsEvicted: bigint("web_shell_requests_evicted", { mode: "bigint" }).default(sql`0`).notNull(),
    webShellLateWindowExpired: bigint("web_shell_late_window_expired", { mode: "bigint" }).default(sql`0`).notNull(),
    udpSendRepeatsSuppressed: bigint("udp_send_repeats_suppressed", { mode: "bigint" }).default(sql`0`).notNull(),
    udpSendFlowsEvicted: bigint("udp_send_flows_evicted", { mode: "bigint" }).default(sql`0`).notNull(),
    sensors: jsonb().notNull(),
  },
  (table) => [
    index("agent_health_tenant_id_idx").using("btree", table.tenantId.asc().nullsLast()),
    foreignKey({
      columns: [table.agentId],
      foreignColumns: [agents.id],
      name: "agent_health_agent_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const decoyTokens = pgTable(
  "decoy_tokens",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    agentId: text("agent_id").notNull(),
    tokenSha256: text("token_sha256").notNull(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    lastRegisteredAt: timestamp("last_registered_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    index("decoy_tokens_agent_id_idx").using("btree", table.agentId.asc().nullsLast()),
    uniqueIndex("decoy_tokens_agent_id_token_sha256_key").using(
      "btree",
      table.agentId.asc().nullsLast(),
      table.tokenSha256.asc().nullsLast(),
    ),
    index("decoy_tokens_tenant_id_idx").using("btree", table.tenantId.asc().nullsLast()),
    index("decoy_tokens_token_sha256_idx").using("btree", table.tokenSha256.asc().nullsLast()),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "decoy_tokens_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    foreignKey({
      columns: [table.agentId],
      foreignColumns: [agents.id],
      name: "decoy_tokens_agent_id_fkey",
    }).onUpdate("cascade"),
  ],
);

export const detections = pgTable(
  "detections",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    agentId: text("agent_id").notNull(),
    caseId: text("case_id"),
    fleetCaseId: text("fleet_case_id"),
    timestamp: timestamp({ precision: 3, mode: "date" }).notNull(),
    technique: text().notNull(),
    severity: text().notNull(),
    ingestId: text("ingest_id"),
    ingestPayloadHash: text("ingest_payload_hash"),
    event: jsonb().notNull(),
    meta: jsonb().notNull(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp("updated_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("detections_agent_id_ingest_id_key").using(
      "btree",
      table.agentId.asc().nullsLast(),
      table.ingestId.asc().nullsLast(),
    ),
    index("detections_agent_id_timestamp_idx").using(
      "btree",
      table.agentId.asc().nullsLast(),
      table.timestamp.asc().nullsLast(),
    ),
    index("detections_case_id_idx").using("btree", table.caseId.asc().nullsLast()),
    index("detections_fleet_case_id_idx").using("btree", table.fleetCaseId.asc().nullsLast()),
    index("detections_technique_idx").using("btree", table.technique.asc().nullsLast()),
    index("detections_tenant_id_timestamp_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.timestamp.asc().nullsLast(),
    ),
    index("detections_tenant_id_updated_at_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.updatedAt.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "detections_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    foreignKey({
      columns: [table.caseId],
      foreignColumns: [cases.id],
      name: "detections_case_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("set null"),
    foreignKey({
      columns: [table.fleetCaseId],
      foreignColumns: [fleetCases.id],
      name: "detections_fleet_case_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("set null"),
  ],
);

export const cases = pgTable(
  "cases",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    title: text().notNull(),
    description: text(),
    severity: text().notNull(),
    status: text().notNull(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp("updated_at", { precision: 3, mode: "date" })
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("cases_severity_idx").using("btree", table.severity.asc().nullsLast()),
    index("cases_tenant_id_status_created_at_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.status.asc().nullsLast(),
      table.createdAt.asc().nullsLast(),
    ),
    index("cases_tenant_id_updated_at_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.updatedAt.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "cases_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const fleetCases = pgTable(
  "fleet_cases",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    severity: text().notNull(),
    status: text().default("open").notNull(),
    agentCount: integer("agent_count").notNull(),
    firstAt: timestamp("first_at", { precision: 3, mode: "date" }).notNull(),
    lastAt: timestamp("last_at", { precision: 3, mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp("updated_at", { precision: 3, mode: "date" })
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("fleet_cases_tenant_id_status_created_at_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.status.asc().nullsLast(),
      table.createdAt.asc().nullsLast(),
    ),
    index("fleet_cases_tenant_id_updated_at_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.updatedAt.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "fleet_cases_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const fleetCaseEntities = pgTable(
  "fleet_case_entities",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    fleetCaseId: text("fleet_case_id").notNull(),
    kind: text().notNull(),
    key: text().notNull(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    index("fleet_case_entities_fleet_case_id_idx").using("btree", table.fleetCaseId.asc().nullsLast()),
    uniqueIndex("fleet_case_entities_tenant_id_kind_key_key").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.kind.asc().nullsLast(),
      table.key.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.fleetCaseId],
      foreignColumns: [fleetCases.id],
      name: "fleet_case_entities_fleet_case_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const caseNarratives = pgTable(
  "case_narratives",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    caseId: text("case_id").notNull(),
    narrative: text().notNull(),
    citations: jsonb().notNull(),
    model: text().notNull(),
    provider: text().notNull(),
    promptVersion: integer("prompt_version").notNull(),
    generatedBy: text("generated_by").notNull(),
    generatedAt: timestamp("generated_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    index("case_narratives_case_id_generated_at_idx").using(
      "btree",
      table.caseId.asc().nullsLast(),
      table.generatedAt.asc().nullsLast(),
    ),
    index("case_narratives_tenant_id_generated_at_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.generatedAt.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "case_narratives_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    foreignKey({
      columns: [table.caseId],
      foreignColumns: [cases.id],
      name: "case_narratives_case_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    userId: text("user_id").notNull(),
    action: text().notNull(),
    resource: text().notNull(),
    details: jsonb(),
    timestamp: timestamp({ precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    index("audit_logs_action_idx").using("btree", table.action.asc().nullsLast()),
    index("audit_logs_tenant_id_timestamp_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.timestamp.asc().nullsLast(),
    ),
    index("audit_logs_user_id_timestamp_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.timestamp.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "audit_logs_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const tenants = pgTable("tenants", {
  id: text()
    .primaryKey()
    .notNull()
    .$defaultFn(() => randomUUID()),
  name: text().notNull(),
  createdAt: timestamp("created_at", { precision: 3, mode: "date" })
    .default(sql`CURRENT_TIMESTAMP`)
    .notNull(),
  lakeRetentionDays: integer("lake_retention_days").default(90).notNull(),
});

export const corpusVersions = pgTable(
  "corpus_versions",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    version: integer().notNull(),
    sampleCount: integer("sample_count").notNull(),
    exportUrl: text("export_url"),
    exportSha256: text("export_sha256"),
    status: text().default("collecting").notNull(),
    finalizingSince: timestamp("finalizing_since", { precision: 3, mode: "date" }),
    collectionStart: timestamp("collection_start", { precision: 3, mode: "date" }).notNull(),
    collectionEnd: timestamp("collection_end", { precision: 3, mode: "date" }),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    index("corpus_versions_tenant_id_status_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.status.asc().nullsLast(),
    ),
    index("corpus_versions_tenant_id_version_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.version.asc().nullsLast(),
    ),
    uniqueIndex("corpus_versions_tenant_id_version_key").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.version.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "corpus_versions_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const corpusSamples = pgTable(
  "corpus_samples",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    corpusVersionId: text("corpus_version_id").notNull(),
    agentId: text("agent_id").notNull(),
    timestamp: timestamp({ precision: 3, mode: "date" }).notNull(),
    eventType: text("event_type").notNull(),
    event: jsonb().notNull(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    index("corpus_samples_agent_id_timestamp_idx").using(
      "btree",
      table.agentId.asc().nullsLast(),
      table.timestamp.asc().nullsLast(),
    ),
    index("corpus_samples_event_type_idx").using("btree", table.eventType.asc().nullsLast()),
    index("corpus_samples_tenant_id_corpus_version_id_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.corpusVersionId.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "corpus_samples_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    foreignKey({
      columns: [table.corpusVersionId],
      foreignColumns: [corpusVersions.id],
      name: "corpus_samples_corpus_version_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const contentReleases = pgTable(
  "content_releases",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    ring: text().notNull(),
    releaseVersion: integer("release_version").notNull(),
    manifestUrl: text("manifest_url").notNull(),
    manifestSha256: text("manifest_sha256").notNull(),
    status: text().default("active").notNull(),
    releasedAt: timestamp("released_at", { precision: 3, mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    index("content_releases_tenant_id_ring_release_version_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.ring.asc().nullsLast(),
      table.releaseVersion.asc().nullsLast(),
    ),
    uniqueIndex("content_releases_tenant_id_ring_release_version_key").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.ring.asc().nullsLast(),
      table.releaseVersion.asc().nullsLast(),
    ),
    index("content_releases_tenant_id_ring_status_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.ring.asc().nullsLast(),
      table.status.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "content_releases_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const prevalenceSightings = pgTable(
  "prevalence_sightings",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    agentId: text("agent_id").notNull(),
    kind: text().notNull(),
    key: text().notNull(),
    firstSeen: timestamp("first_seen", { precision: 3, mode: "date" }).notNull(),
    lastSeen: timestamp("last_seen", { precision: 3, mode: "date" }).notNull(),
    count: integer().default(1).notNull(),
  },
  (table) => [
    uniqueIndex("prevalence_sightings_tenant_id_kind_key_agent_id_key").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.kind.asc().nullsLast(),
      table.key.asc().nullsLast(),
      table.agentId.asc().nullsLast(),
    ),
    index("prevalence_sightings_tenant_id_kind_key_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.kind.asc().nullsLast(),
      table.key.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "prevalence_sightings_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const ingestStats = pgTable(
  "ingest_stats",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    agentId: text("agent_id").notNull(),
    kind: text().notNull(),
    bucket: timestamp({ precision: 3, mode: "date" }).notNull(),
    received: integer().default(0).notNull(),
    accepted: integer().default(0).notNull(),
    skipped: integer().default(0).notNull(),
    refused4Xx: integer("refused_4xx").default(0).notNull(),
    refused5Xx: integer("refused_5xx").default(0).notNull(),
    lagSumMs: bigint("lag_sum_ms", { mode: "bigint" }).default(sql`0`).notNull(),
    lagCount: integer("lag_count").default(0).notNull(),
    lagMaxMs: bigint("lag_max_ms", { mode: "bigint" }),
    lastAcceptedAt: timestamp("last_accepted_at", { precision: 3, mode: "date" }),
  },
  (table) => [
    uniqueIndex("ingest_stats_tenant_id_agent_id_kind_bucket_key").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.agentId.asc().nullsLast(),
      table.kind.asc().nullsLast(),
      table.bucket.asc().nullsLast(),
    ),
    index("ingest_stats_tenant_id_bucket_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.bucket.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "ingest_stats_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const authUser = pgTable(
  "auth_user",
  {
    id: text().primaryKey().notNull(),
    name: text().notNull(),
    email: text().notNull(),
    emailVerified: boolean("email_verified").default(false).notNull(),
    image: text(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp("updated_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [uniqueIndex("auth_user_email_key").using("btree", table.email.asc().nullsLast())],
);

export const authAccount = pgTable(
  "auth_account",
  {
    id: text().primaryKey().notNull(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { precision: 3, mode: "date" }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { precision: 3, mode: "date" }),
    scope: text(),
    password: text(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp("updated_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("auth_account_user_id_idx").using("btree", table.userId.asc().nullsLast()),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [authUser.id],
      name: "auth_account_user_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const authOrganization = pgTable(
  "auth_organization",
  {
    id: text().primaryKey().notNull(),
    name: text().notNull(),
    slug: text().notNull(),
    logo: text(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    metadata: text(),
  },
  (table) => [uniqueIndex("auth_organization_slug_key").using("btree", table.slug.asc().nullsLast())],
);

export const authMember = pgTable(
  "auth_member",
  {
    id: text().primaryKey().notNull(),
    organizationId: text("organization_id").notNull(),
    userId: text("user_id").notNull(),
    role: text().notNull(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    index("auth_member_organization_id_idx").using("btree", table.organizationId.asc().nullsLast()),
    index("auth_member_user_id_idx").using("btree", table.userId.asc().nullsLast()),
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [authOrganization.id],
      name: "auth_member_organization_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [authUser.id],
      name: "auth_member_user_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const authVerification = pgTable(
  "auth_verification",
  {
    id: text().primaryKey().notNull(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamp("expires_at", { precision: 3, mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp("updated_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [index("auth_verification_identifier_idx").using("btree", table.identifier.asc().nullsLast())],
);

export const authInvitation = pgTable(
  "auth_invitation",
  {
    id: text().primaryKey().notNull(),
    organizationId: text("organization_id").notNull(),
    email: text().notNull(),
    role: text(),
    status: text().notNull(),
    expiresAt: timestamp("expires_at", { precision: 3, mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    inviterId: text("inviter_id").notNull(),
  },
  (table) => [
    index("auth_invitation_organization_id_idx").using("btree", table.organizationId.asc().nullsLast()),
    foreignKey({
      columns: [table.organizationId],
      foreignColumns: [authOrganization.id],
      name: "auth_invitation_organization_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    foreignKey({
      columns: [table.inviterId],
      foreignColumns: [authUser.id],
      name: "auth_invitation_inviter_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const hunts = pgTable(
  "hunts",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    name: text().notNull(),
    description: text(),
    ownerId: text("owner_id").notNull(),
    query: jsonb().notNull(),
    version: integer().default(1).notNull(),
    scheduleMinutes: integer("schedule_minutes"),
    active: boolean().default(true).notNull(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp("updated_at", { precision: 3, mode: "date" })
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("hunts_active_schedule_minutes_idx").using(
      "btree",
      table.active.asc().nullsLast(),
      table.scheduleMinutes.asc().nullsLast(),
    ),
    index("hunts_tenant_id_created_at_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.createdAt.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "hunts_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const huntRuns = pgTable(
  "hunt_runs",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    huntId: text("hunt_id").notNull(),
    tenantId: text("tenant_id").notNull(),
    startedAt: timestamp("started_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    finishedAt: timestamp("finished_at", { precision: 3, mode: "date" }),
    queryVersion: integer("query_version").notNull(),
    query: jsonb().notNull(),
    matchCount: integer("match_count").default(0).notNull(),
    newMatchCount: integer("new_match_count").default(0).notNull(),
    sampleDetectionIds: jsonb("sample_detection_ids").notNull(),
    error: text(),
    trigger: text().notNull(),
    sampleEvents: jsonb("sample_events").default([]).notNull(),
    truncated: boolean().default(false).notNull(),
    incomplete: boolean().default(false).notNull(),
  },
  (table) => [
    index("hunt_runs_hunt_id_started_at_idx").using(
      "btree",
      table.huntId.asc().nullsLast(),
      table.startedAt.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.huntId],
      foreignColumns: [hunts.id],
      name: "hunt_runs_hunt_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "hunt_runs_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const notifications = pgTable(
  "notifications",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    channelId: text("channel_id").notNull(),
    event: text().notNull(),
    subject: text().notNull(),
    seq: integer().notNull(),
    payload: jsonb().notNull(),
    attempts: integer().default(0).notNull(),
    nextAttemptAt: timestamp("next_attempt_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    lockedUntil: timestamp("locked_until", { precision: 3, mode: "date" }),
    leaseId: text("lease_id"),
    lastAttemptAt: timestamp("last_attempt_at", { precision: 3, mode: "date" }),
    deliveredAt: timestamp("delivered_at", { precision: 3, mode: "date" }),
    failedAt: timestamp("failed_at", { precision: 3, mode: "date" }),
    lastStatus: integer("last_status"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    uniqueIndex("notifications_channel_id_subject_seq_key").using(
      "btree",
      table.channelId.asc().nullsLast(),
      table.subject.asc().nullsLast(),
      table.seq.asc().nullsLast(),
    ),
    index("notifications_delivered_at_failed_at_next_attempt_at_idx").using(
      "btree",
      table.deliveredAt.asc().nullsLast(),
      table.failedAt.asc().nullsLast(),
      table.nextAttemptAt.asc().nullsLast(),
    ),
    index("notifications_tenant_id_created_at_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.createdAt.asc().nullsLast(),
    ),
    index("notifications_tenant_id_last_attempt_at_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.lastAttemptAt.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "notifications_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    foreignKey({
      columns: [table.channelId],
      foreignColumns: [notificationChannels.id],
      name: "notifications_channel_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const commonSetSnapshots = pgTable(
  "common_set_snapshots",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    builtAt: timestamp("built_at", { precision: 3, mode: "date" }).notNull(),
    hostsCovered: integer("hosts_covered").notNull(),
    minHosts: integer("min_hosts").notNull(),
    entryCount: integer("entry_count").notNull(),
    sha256: text().notNull(),
    size: integer().notNull(),
    manifest: jsonb().notNull(),
    artifact: bytea("artifact").notNull(),
    updatedAt: timestamp("updated_at", { precision: 3, mode: "date" })
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("common_set_snapshots_tenant_id_key").using("btree", table.tenantId.asc().nullsLast()),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "common_set_snapshots_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const mlScoreSamples = pgTable(
  "ml_score_samples",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    hostId: text("host_id").notNull(),
    modelFamily: text("model_family").notNull(),
    modelVersion: text("model_version").notNull(),
    pid: integer().notNull(),
    generation: bigint({ mode: "number" }),
    score: doublePrecision().notNull(),
    observedAt: timestamp("observed_at", { precision: 3, mode: "date" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("ml_score_samples_tenant_model_observed_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.modelFamily.asc().nullsLast(),
      table.modelVersion.asc().nullsLast(),
      table.observedAt.desc().nullsLast(),
    ),
    index("ml_score_samples_observed_at_idx").using("btree", table.observedAt.asc().nullsLast()),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "ml_score_samples_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const mlSiteThresholds = pgTable(
  "ml_site_thresholds",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    modelFamily: text("model_family").notNull(),
    modelVersion: text("model_version").notNull(),
    threshold: doublePrecision().notNull(),
    processCount: integer("process_count").notNull(),
    hostsCovered: integer("hosts_covered").notNull(),
    calibratedAt: timestamp("calibrated_at", { precision: 3, mode: "date" }).notNull(),
    manifest: jsonb().notNull(),
    updatedAt: timestamp("updated_at", { precision: 3, mode: "date" })
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("ml_site_thresholds_tenant_model_key").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.modelFamily.asc().nullsLast(),
      table.modelVersion.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "ml_site_thresholds_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const mlSiteCalibrationHolds = pgTable(
  "ml_site_calibration_holds",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    modelFamily: text("model_family").notNull(),
    modelVersion: text("model_version").notNull(),
    heldAt: timestamp("held_at", { precision: 3, mode: "date" })
      .notNull()
      .$defaultFn(() => new Date()),
    heldBy: text("held_by"),
  },
  (table) => [
    uniqueIndex("ml_site_calibration_holds_tenant_model_key").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.modelFamily.asc().nullsLast(),
      table.modelVersion.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "ml_site_calibration_holds_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const lakeBatches = pgTable(
  "lake_batches",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    agentId: text("agent_id").notNull(),
    receivedAt: timestamp("received_at", { precision: 3, mode: "date" }).notNull(),
    events: jsonb().notNull(),
    eventCount: integer("event_count").notNull(),
    flushId: text("flush_id"),
    archivedAt: timestamp("archived_at", { precision: 3, mode: "date" }),
  },
  (table) => [
    index("lake_batches_flush_id_idx").using("btree", table.flushId.asc().nullsLast()),
    index("lake_batches_received_at_idx").using("btree", table.receivedAt.asc().nullsLast()),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "lake_batches_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const lakeDeletions = pgTable(
  "lake_deletions",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    date: text().notNull(),
    objectCount: integer("object_count").notNull(),
    bytes: bigint({ mode: "bigint" }).notNull(),
    manifestSha256: text("manifest_sha256").notNull(),
    runId: text("run_id").notNull(),
    deletedAt: timestamp("deleted_at", { precision: 3, mode: "date" }).notNull(),
    completedAt: timestamp("completed_at", { precision: 3, mode: "date" }),
    deletedCount: integer("deleted_count"),
    failedCount: integer("failed_count"),
    arrivedDuringDeletion: integer("arrived_during_deletion"),
    error: text(),
    verifiedEmpty: boolean("verified_empty").default(false).notNull(),
  },
  (table) => [
    index("lake_deletions_tenant_id_date_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.date.asc().nullsLast(),
    ),
  ],
);

export const notificationChannels = pgTable(
  "notification_channels",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    kind: text().default("webhook").notNull(),
    host: text().notNull(),
    urlKeyId: text("url_key_id").notNull(),
    urlSealed: text("url_sealed").notNull(),
    secretKeyId: text("secret_key_id").notNull(),
    secretSealed: text("secret_sealed").notNull(),
    prevSecretKeyId: text("prev_secret_key_id"),
    prevSecretSealed: text("prev_secret_sealed"),
    prevSecretUntil: timestamp("prev_secret_until", { precision: 3, mode: "date" }),
    events: text().array(),
    huntIds: text("hunt_ids").array(),
    status: text().default("active").notNull(),
    cooldownSeconds: integer("cooldown_seconds").default(1800).notNull(),
    lastStatusCode: integer("last_status_code"),
    lastError: text("last_error"),
    lastDeliveredAt: timestamp("last_delivered_at", { precision: 3, mode: "date" }),
    pauseCountFrom: timestamp("pause_count_from", { precision: 3, mode: "date" }),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    index("notification_channels_tenant_id_idx").using("btree", table.tenantId.asc().nullsLast()),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "notification_channels_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const lakeCompactions = pgTable(
  "lake_compactions",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    date: text().notNull(),
    type: text().notNull(),
    runId: text("run_id").notNull(),
    outputKey: text("output_key").notNull(),
    inputKeys: jsonb("input_keys").notNull(),
    rowCount: integer("row_count").notNull(),
    bytesIn: bigint("bytes_in", { mode: "bigint" }).notNull(),
    bytesOut: bigint("bytes_out", { mode: "bigint" }).notNull(),
    startedAt: timestamp("started_at", { precision: 3, mode: "date" }).notNull(),
    completedAt: timestamp("completed_at", { precision: 3, mode: "date" }),
    finishedHow: text("finished_how"),
    deletedCount: integer("deleted_count"),
    error: text(),
  },
  (table) => [
    index("lake_compactions_tenant_id_date_type_completed_at_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.date.asc().nullsLast(),
      table.type.asc().nullsLast(),
      table.completedAt.asc().nullsLast(),
    ),
  ],
);

export const agents = pgTable(
  "agents",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    enrollmentId: text("enrollment_id").notNull(),
    hostname: text(),
    version: text(),
    ring: text().default("prod").notNull(),
    /** The last authenticated upload; null until the first one. */
    lastSeen: timestamp("last_seen", { precision: 3, mode: "date" }),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    // The certificate the server issued for this agent, when it issues one. Null on a row created
    // by the admin-registration path (which only reserves an enrollment id); set when the agent
    // enrols and the server signs its CSR. `certStatus` is "none" until issuance, then "active",
    // then "revoked"; the fingerprint is the SHA-256 of the DER, for matching and revocation.
    certSerial: text("cert_serial"),
    certFingerprint: text("cert_fingerprint"),
    certIssuedAt: timestamp("cert_issued_at", { precision: 3, mode: "date" }),
    certNotAfter: timestamp("cert_not_after", { precision: 3, mode: "date" }),
    certStatus: text("cert_status").default("none").notNull(),
  },
  (table) => [
    index("agents_enrollment_id_idx").using("btree", table.enrollmentId.asc().nullsLast()),
    uniqueIndex("agents_cert_fingerprint_key").using("btree", table.certFingerprint.asc().nullsLast()),
    uniqueIndex("agents_enrollment_id_key").using("btree", table.enrollmentId.asc().nullsLast()),
    index("agents_tenant_id_last_seen_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.lastSeen.asc().nullsLast(),
    ),
    index("agents_tenant_id_ring_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.ring.asc().nullsLast(),
    ),
    index("agents_tenant_id_ring_last_seen_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.ring.asc().nullsLast(),
      table.lastSeen.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "agents_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

/**
 * A bearer token an admin mints so a host can enrol itself: the agent presents it once to
 * `POST /api/v1/enroll`, the server picks the enrollment id and signs the agent's CSR. The token
 * is the whole credential for that unauthenticated route, so it is stored only as a SHA-256 hash
 * (the plaintext is shown to the admin once, at mint), and it is bounded three ways — it expires,
 * it has a use cap, and it can be revoked. A new agent lands in `ring`.
 */
export const enrollmentTokens = pgTable(
  "enrollment_tokens",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    tokenHash: text("token_hash").notNull(),
    ring: text().default("prod").notNull(),
    label: text(),
    maxUses: integer("max_uses").notNull(),
    usedCount: integer("used_count").default(0).notNull(),
    expiresAt: timestamp("expires_at", { precision: 3, mode: "date" }).notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    revokedAt: timestamp("revoked_at", { precision: 3, mode: "date" }),
  },
  (table) => [
    uniqueIndex("enrollment_tokens_token_hash_key").using("btree", table.tokenHash.asc().nullsLast()),
    index("enrollment_tokens_tenant_id_idx").using("btree", table.tenantId.asc().nullsLast()),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "enrollment_tokens_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const binaryReleases = pgTable(
  "binary_releases",
  {
    id: text()
      .primaryKey()
      .notNull()
      .$defaultFn(() => randomUUID()),
    tenantId: text("tenant_id").notNull(),
    ring: text().notNull(),
    releaseVersion: integer("release_version").notNull(),
    manifestUrl: text("manifest_url").notNull(),
    manifestSha256: text("manifest_sha256").notNull(),
    status: text().default("active").notNull(),
    releasedAt: timestamp("released_at", { precision: 3, mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    uniqueIndex("binary_releases_tenant_id_ring_release_version_key").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.ring.asc().nullsLast(),
      table.releaseVersion.asc().nullsLast(),
    ),
    index("binary_releases_tenant_id_ring_status_idx").using(
      "btree",
      table.tenantId.asc().nullsLast(),
      table.ring.asc().nullsLast(),
      table.status.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "binary_releases_tenant_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const authSession = pgTable(
  "auth_session",
  {
    id: text().primaryKey().notNull(),
    expiresAt: timestamp("expires_at", { precision: 3, mode: "date" }).notNull(),
    token: text().notNull(),
    createdAt: timestamp("created_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp("updated_at", { precision: 3, mode: "date" })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull()
      .$onUpdate(() => new Date()),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id").notNull(),
    activeOrganizationId: text("active_organization_id"),
  },
  (table) => [
    uniqueIndex("auth_session_token_key").using("btree", table.token.asc().nullsLast()),
    index("auth_session_user_id_idx").using("btree", table.userId.asc().nullsLast()),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [authUser.id],
      name: "auth_session_user_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const notificationStates = pgTable(
  "notification_states",
  {
    channelId: text("channel_id").notNull(),
    subject: text().notNull(),
    state: text().notNull(),
    updatedAt: timestamp("updated_at", { precision: 3, mode: "date" })
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdate(() => new Date()),
  },
  (table) => [
    foreignKey({
      columns: [table.channelId],
      foreignColumns: [notificationChannels.id],
      name: "notification_states_channel_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    primaryKey({ columns: [table.channelId, table.subject], name: "notification_states_pkey" }),
  ],
);
