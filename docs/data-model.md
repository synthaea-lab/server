# Data model

The server's state is in PostgreSQL, defined by one Drizzle schema,
[`lib/db/schema.ts`](../lib/db/schema.ts), and applied by the migrations under
[`drizzle/`](../drizzle). Record names in this page (`Agent`, `Tenant`) name the rows of a table;
the table is their `snake_case` plural and a column the `snake_case` of its field (`Agent` rows
are in `agents`, `lastSeen` is `last_seen`); the schema exports each table under its camelCase
plural (`agents`, `fleetCases`). The only state outside the database is the optional
[telemetry archive](../datalake/README.md) and the file-system
[artifact store](content-and-releases.md#the-artifact-store).

## Tenancy in the schema

`Tenant` is the root. Every tenant-owned model carries a `tenantId` and, with the few exceptions
noted below, a relation to `Tenant` with `onDelete: Cascade`, so a tenant's rows go with it.
Isolation between tenants is the application's job: every query filters on `tenantId`, and the
database has no row-level security policies ([Security model](security-model.md#tenant-isolation)).

`Organization`, better-auth's tenancy table, shares its `id` with `Tenant`. Nothing in the schema
links the two; [`provisionTenant`](../lib/access/tenant-provisioning.ts) creates both in one transaction,
and a session's `activeOrganizationId` is used as the tenant id.

## Models by area

### Fleet

| Model | One row per | Notes |
| --- | --- | --- |
| `Tenant` | Tenant | `lakeRetentionDays` (default 90) is the telemetry archive retention; `0` keeps nothing. |
| `Agent` | Enrolled agent | `enrollmentId` is the certificate CN, unique across tenants. `ring` defaults to `prod`. `lastSeen` is updated by every authenticated upload, and null until the first one. |
| `AgentHealth` | Agent | The latest health beacon, overwritten by each one: version, per-sensor state (`sensors` JSON), spool size, cumulative loss, rarity, self-protection and IOC counters (`BigInt`), and `lossObservedAt`, the server time a loss counter last rose. |
| `IngestStat` | Tenant, agent, kind and hour | Received, accepted, skipped and refused counts and event lag for `events`, `detection` and `beacon`. |
| `DecoyToken` | Agent and token hash | SHA-256 of a planted decoy credential. Unique per agent and hash; several agents may hold the same hash. The relation to `Agent` is `NoAction`, so an agent holding decoys cannot be deleted while they would silently stop alarming. |

### Detections and cases

| Model | One row per | Notes |
| --- | --- | --- |
| `Detection` | Detection | `event` holds the triggering event and `meta` the rest of the agent's detection ([Agent protocol](agent-protocol.md#detections)). `caseId` is null until `group-detections` assigns it; `fleetCaseId` is set when `join-fleet-cases` links it. `(agentId, ingestId)` is unique for idempotent uploads. `updatedAt` moves on every change, which is what a narrative's staleness is checked against. |
| `Case` | Case of one host | `severity` (`low` to `critical`), `status` (`open`, `investigating`, `resolved`, `false_positive`). Deleting a case sets its detections' `caseId` to null; evidence is never deleted with a case. |
| `FleetCase` | Cross-host case | Written only by `join-fleet-cases`; rebuildable from the detections. `severity` is the highest of its detections and never decreases. |
| `FleetCaseEntity` | Tenant, kind and key | A `sha256` or `identity` a fleet case joined on. Unique per tenant, so a later sighting grows the existing fleet case instead of opening another. |
| `CaseNarrative` | Generated narrative | Append-only: text, citations (detection id and claim), model, provider label, prompt version and who generated it. |

### Prevalence

| Model | One row per | Notes |
| --- | --- | --- |
| `PrevalenceSighting` | Tenant, kind, key and agent | `kind` is `sha256`, `image_path`, `transition` or `domain`. First seen, last seen and a count. "Seen on N hosts" is a count of rows for a key, so it is exact. |
| `CommonSetSnapshot` | Tenant | The latest signed common-set snapshot: the Bloom filter bytes (`artifact`), the signed `manifest` and the build parameters. Replaced by each build. |

### Hunting

| Model | One row per | Notes |
| --- | --- | --- |
| `Hunt` | Saved hunt | `query` is a validated, versioned structured query, never SQL. `version` increases on every change to the query. `scheduleMinutes` null means manual only. |
| `HuntRun` | Run of a hunt | Append-only. The query as it ran, match and new-match counts (for an event hunt, new means written to the archive after the previous run started, by the `archived_at` column, not by the agent's own event stamp), up to 100 sample detection ids (a detection hunt) or the newest 50 events as typed columns (`sample_events`, a hunt over the event archive, with `truncated` and `incomplete` flags), and an error when the run failed. The newest 100 runs per hunt are kept. |

### Content and releases

| Model | One row per | Notes |
| --- | --- | --- |
| `ContentRelease` | Tenant, ring and version | Points at a signed content manifest (`manifestUrl`, `manifestSha256`). `status` is `active`, `halted` or `rolled_back`. |
| `BinaryRelease` | Tenant, ring and version | Points at a signed binary release manifest. `status` is `active` or `halted`. |
| `CorpusVersion`, `CorpusSample` | Corpus version, sample | Benign telemetry samples per tenant, finalized into a JSONL export. |

### Notifications

| Model | One row per | Notes |
| --- | --- | --- |
| `NotificationChannel` | Webhook | URL and signing secret sealed with AES-256-GCM (`*Sealed`, `*KeyId`), the previous secret during a 24-hour rotation overlap, the subscribed events and hunts, `status` (`active`, `paused`, `disabled`), a per-subject cooldown and the last delivery outcome. |
| `NotificationState` | Channel and subject | The host state (`healthy`, `degraded`, `silent`) this channel was last told about this agent, so transitions are found per channel. |
| `Notification` | Channel and event | The outbox. `seq` increases per channel and subject so receivers can order events. Lease fields (`lockedUntil`, `leaseId`) let one delivery tick own a row; `deliveredAt` or `failedAt` closes it. |

### Telemetry archive

| Model | One row per | Notes |
| --- | --- | --- |
| `LakeBatch` | Accepted event batch | The queue between ingest and the Parquet writer, filled only while the archive is on. `flushId` assigns a batch to one flush before any file is written, so a retried flush rewrites the same files. `archivedAt` is the flush's archive time, taken once under its lock just before its first put and kept on retries only while a file of the flush exists: a retry lists the flush's keys before it puts, and if the store answers and none exists (outage, crash or kill before the first put landed) the flush takes a fresh stamp; if the store cannot list, the retry fails and the flush stays queued. A put that timed out but lands later can still be counted twice (accepted). A store without `list` keeps the stamp. A Parquet row carries it as `archived_at`; a run's miss window is one flush's write, and an event hunt's new count is a floor when the run is truncated or incomplete; a file written before that column existed has none and its rows read as their own `ts`. |
| `LakeDeletion` | Deleted `date=` partition | Written before a retention deletion (object count, bytes, a SHA-256 over the listing) and completed after it. No relation to `Tenant`, so the record outlives the tenant it is about. |

### Audit and authentication

| Model | Notes |
| --- | --- |
| `AuditLog` | Tenant, user (`system` for jobs), action, resource and JSON details of every administrative change. Actions are listed in [`AuditAction`](../lib/audit.ts). |
| `User`, `Session`, `Account`, `Verification`, `Organization`, `Member`, `Invitation` | better-auth's tables (`auth_*`), with its own model and field names. `Member.role` holds the tenant role. [`lib/auth.ts`](../lib/auth.ts) maps better-auth's model names (`user`, `session`, …) to these tables for its Drizzle adapter; the columns' TypeScript keys are better-auth's field names, so no field is mapped. A better-auth upgrade can require new fields; [`tests/integration/console-auth.test.ts`](../tests/integration/console-auth.test.ts) and [`auth-drizzle-adapter.test.ts`](../tests/integration/auth-drizzle-adapter.test.ts) fail when one is missing. |

## Domain unions

The small sets of strings a `ring`, `severity`, `status`, `kind` or `trigger` column may hold are
written down once in [`lib/domain.ts`](../lib/domain.ts) — the value list, its TypeScript type, a
zod schema and a guard for each. A feature module takes its union from there and keeps its own
logic (how severity ranks, which statuses count as active); a route validates a query parameter
with the schema, and a read boundary narrows a column with the guard instead of an `as` cast.

**Why it is built this way.** Each union used to be declared next to the code that first needed it —
severity in two places with two orderings — so a reader could not see the whole set from any one
site, and a raw `?status`/`?kind` reached a query unchecked. One home makes the allowed values and
their schema a single edit.

**Follow-up (not done).** The columns are still `text`; turning them into PostgreSQL enums or adding
`CHECK` constraints so the database refuses an out-of-union value is a schema change tracked in the
backlog, not part of centralizing the TypeScript side.

## Applying the schema

The schema is [`lib/db/schema.ts`](../lib/db/schema.ts) (Drizzle), and every environment gets it
from the migrations under [`drizzle/`](../drizzle), applied in order by `npm run db:migrate`
([`scripts/db-migrate.mjs`](../scripts/db-migrate.mjs)): the Compose stack before it starts the
application, CI and [`scripts/run-tests.sh`](../scripts/run-tests.sh) on their fresh test database,
a deployment before it starts the new version.

- **Changing the schema.** Edit `lib/db/schema.ts`, run `npm run db:generate` to write the next
  migration, read the SQL it wrote, and commit both. A new non-null column on a table with rows
  needs a default.
- **The baseline.** `drizzle/0000_baseline.sql` is the schema as Prisma had built it, taken with
  `drizzle-kit pull`: applied to an empty database it gives the same schema, object for object.
  A database built before the migrations (by `prisma db push`) is adopted: its tables are kept and
  the baseline recorded as applied. One older than the baseline is refused: it is brought up to
  date once with `npx prisma db push` from server commit `9874096`, the last with a Prisma schema.
## Writing queries

The server reads and writes through Drizzle (`db` from [`lib/db`](../lib/db/index.ts)), with its
query builder: typed queries over the schema, never a query written as SQL text.

**Why it is built this way.** Until November 2026 the server used Prisma, with no migration files
(`prisma db push`) and about forty raw SQL queries wherever Prisma had no call for what a query
needed (window functions, upserts that fold counters, `FOR UPDATE SKIP LOCKED`, advisory locks).
Those queries were untyped and invisible to a schema change. The owner chose Drizzle so that every
query, those included, is typed against the schema, and so that the schema is versioned
migrations every environment applies the same way. The move went one area at a time with both
clients on the same database, the integration suite unchanged as the safety net; it surfaced and
fixed bugs on the way (a server crash on a lost connection, a time limit that did not cover idle
time, a feed page that could drop a detection).

- **Store functions take an `Executor`** (`Db | Tx`), so they run alone or inside the caller's
  `db.transaction(async (tx) => …)`. An audited change writes its row with
  [`recordAudit(tx, …)`](../lib/audit.ts) in the same transaction.
- **Each kind of query has a builder form:**
  - a read with its related rows: `db.query.<table>.findMany({ where, with, orderBy, limit })`;
  - a select: `db.select({ … }).from(…).where(and(eq(…), …))`, counts with `count()` or `db.$count`;
  - an upsert: `insert(…).values(…).onConflictDoUpdate({ target, set })`; a `set` that folds the
    proposed row into the stored one reads it with [`excluded(column)`](../lib/db/upsert.ts);
  - a substring match: `ilike(column, containsPattern(text))` ([`lib/db/errors.ts`](../lib/db/errors.ts));
  - a queue claim: `.for("update", { skipLocked: true })`.
- **An expression the builder has no call for goes in a `sql` fragment, never a whole query.**
  Examples are `row_number() over (…)`, `count(*) filter (…)` and `col + 1`. Typed as `sql<T>`,
  it sits inside a builder query, and the pull request that adds one says why.
- **Advisory locks and transaction time limits** use [`lib/db/locks.ts`](../lib/db/locks.ts):
  `tryTransactionLock`, `takeTransactionLock` to wait for it, and `limitTransactionTime`, which
  bounds both a statement and the idle time between two. A lock is `(key, hashtext(name))`, `key`
  a fixed number of the module that takes it, so two modules never contend for one name.
- **Refusals read the SQLSTATE** (`isUniqueViolation`, `isForeignKeyViolation`,
  `isStatementTimeout`, `isUndefinedTable` in `lib/db/errors.ts`), never the message: Drizzle's
  message is the failed query.
- **An update or delete of a row that is gone does nothing.** Where that must be an error (a 404,
  a conflict), the code checks what `.returning()` gave back.
- **Values keep their types**: timestamps are `Date`, 64-bit counters `bigint`, `bytea` a
  `Buffer`. The schema generates uuid ids and stamps `updated_at` on every write.
- **Lost connections are logged, not fatal.** The pool listens for a connection the database ends
  (a time limit, a restart); unheard, Node would take it for an uncaught exception and exit.

At start-up the server checks that the `decoy_tokens` table exists and logs an error if it does
not ([`checkDecoyTable`](../lib/ingest/decoy.ts)), since a missing table would otherwise only show when
a decoy is first used.

## Growth and retention

| Data | Bound |
| --- | --- |
| `AgentHealth`, `CommonSetSnapshot` | One row per agent / tenant. |
| `PrevalenceSighting` | `prune-prevalence` deletes sightings not renewed for `PREVALENCE_RETENTION_DAYS` (180) and caps each tenant at `PREVALENCE_MAX_ROWS_PER_TENANT` (5,000,000), oldest seen first. Keys are capped at 1024 characters. |
| `IngestStat` | Kept 14 days, pruned by `prune-prevalence`. |
| `HuntRun` | Newest 100 per hunt, pruned by `run-hunts`. |
| `Notification` | Delivered rows kept 30 days, failed rows 90, pruned by `deliver-notifications`. |
| `LakeBatch` | Drained by `write-lake`. Unbounded if the archive is on and the job is not scheduled; `detect-lake-backlog` opens a case past a limit. |
| Parquet archive | `prune-lake` deletes partitions older than the tenant's `lakeRetentionDays`. |
| `Detection`, `Case`, `FleetCase`, `CaseNarrative`, `AuditLog`, `DecoyToken` | Not pruned. |
| Content artifacts on disk | `prune-artifacts` deletes artifacts no content release lists. |
