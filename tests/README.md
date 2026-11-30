# Tests

The server's test suites, run with [Vitest](https://vitest.dev).

| Directory | What it holds | Needs |
| --- | --- | --- |
| `unit/` | Pure logic, payload parsing, file formats, route logic with its dependencies mocked, and the console's client bundle rules | Nothing |
| `integration/` | Route handlers called directly against a real database: ingest, cases, hunts, rings, notifications, the telemetry archive, tenant isolation | PostgreSQL |
| `fixtures/` | Golden files and sample inputs the unit tests compare against | |
| `helpers/` | Database fixtures (`db.ts`), header builders (`http.ts`), request builders (`requests.ts`), sibling repository lookup (`siblings.ts`) | |
| `setup.ts` | Loads `.env.test` and the test defaults | |

## Which suite, and what to name it

- **Unit** when a test needs no database: a pure function, or a route handler with its store
  functions and `db` mocked (as `tests/unit/prevalence.test.ts` does). It runs anywhere.
- **Integration** when a test calls a route handler against a real database, through
  `tests/helpers/db.ts`. Name a route's integration test after the route it drives,
  `<route>-route.test.ts` (for example `ioc-stage-route.test.ts`); a cron route's is
  `<job>-cron.test.ts`. Older files predate this convention and are not renamed in bulk; a new
  route test follows it.

## Run

Unit tests run anywhere:

```bash
npx vitest run tests/unit
```

Integration tests expect the database of `docker-compose.test.yml` on port 5433:

```bash
docker compose -f docker-compose.test.yml up -d
DATABASE_URL="postgresql://synthaea:synthaea_test@localhost:5433/synthaea_test" \
  npm run db:migrate
npm run test:integration
```

The integration files run one at a time, because each clears the same database. To start again
from an empty schema, recreate the database (`docker compose -f docker-compose.test.yml down -v`,
then `up -d`) and apply the migrations again.

## Contract tests and sibling repositories

A few tests check files published by the other Synthaea repositories: the agent's event schema
and updater fixtures, the ML pipeline's common-set snapshot fixture and the IOC feeds in rules.
They look for the repositories cloned next to this one:

```text
<parent>/
  agent/    https://github.com/synthaea-lab/agent
  ml/       https://github.com/synthaea-lab/ml
  rules/    https://github.com/synthaea-lab/rules
  server/   this repository
```

`SYNTHAEA_ROOT` points at another parent directory. A test whose sibling is missing is skipped
with a notice; with `SYNTHAEA_REQUIRE_SIBLINGS=1`, it fails instead.

## Write a test

- Integration tests import the route handler and call it with a `NextRequest`. `helpers/db.ts`
  creates tenants and agents; `helpers/requests.ts` builds the request each caller makes —
  `agentRequest` (mTLS headers plus the proxy secret), `sessionRequest` (the middleware's tenant
  and user headers) and `cronRequest` (the `CRON_SECRET` bearer) — over `helpers/http.ts`'s raw
  header builders.
- Clear the database in `beforeEach` with `cleanDatabase()`.
- Cover the other tenant: a route that returns data has a case showing that another tenant's rows
  stay out of reach.
