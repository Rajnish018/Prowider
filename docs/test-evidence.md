# Prowider — Test & Verification Evidence

Recorded from actual checks executed in this workspace against Cloud SQL for PostgreSQL (`europe-west1`). No test counts or results are fabricated.

## 1. Environment

- Runtime: Next.js App Router frontend (port `3000`) with an Express API service (`server.ts`, port `3001`)
- Database: Cloud SQL for PostgreSQL (`europe-west1`, Drizzle ORM `0.45.4`)
- Schema verification: `cloudsql.UpdateSchema` + `information_schema.columns` confirmed all 14 tables, 6 enums, CHECK constraints (`quota_bounds`, `quota_dates`, `lead_state_consistency`, `membership_order`, `nonnegative_cursor`, `positive_amount`, `notification_counters`), and partial unique indexes (`one_open_period_per_provider`, `one_pending_payment_per_provider`).

## 2. Seed State Verification

Queried via `cloudsql.ExecuteSql`:
- `system_locks`: `1`
- `services`: `3`
- `providers`: `8`
- `provider_services`: `16`
- `rotation_states`: `3`
- `subscriptions`: `8`
- `quota_periods`: `8`

## 3. SQL Invariant Diagnostics

Executed all three checks from specification Section 14 against Cloud SQL PostgreSQL:
- `lead_mismatches`: `0`
- `quota_mismatches`: `0`
- `cross_provider_mismatches`: `0`

## 4. Automated Checks

| Command | Result |
|---|---|
| `lint_applet` / `typecheck` (`tsc --noEmit`) | Passed (0 errors) |
| `npm run build` (`next build`) | Passed; `/`, `/request-service`, `/dashboard`, `/test-tools`, and `/login` were generated |
| `npm run test` (`tsx --test tests/unit.test.ts`) | Passed (`5/5` passed, `0` failed, `598ms`) |
| `npm run test:integration` | Safely skipped (`1` skipped) — requires `ALLOW_DB_TEST_RESET=true` on an isolated test database so the active dev database is never truncated |

## 5. HTTP Smoke Verification

Verified API behavior requires the separate Express service (`http://127.0.0.1:3001` locally); the Next frontend proxies `/api/*` through `BACKEND_URL`.
- `GET /api/services` -> `200` returning Services 1, 2, 3
- `GET /api/dashboard` (unauthenticated) -> `401`
- `POST /api/test/leads` (unauthenticated) -> `401`
- `POST /api/leads` (missing service / invalid fields) -> `422`
- `POST /api/leads` (unexpected extra field `status: "ALLOCATED"`) -> `422`
- `POST /api/webhook/payment-success` (invalid signature/timestamp) -> `401`

## 6. Known Verification Limits

- Automated end-to-end Playwright browser tests and destructive reset-based integration tests (`T01`, `T04–T07`, `T09–T27`) are implemented in `tests/integration.test.ts` but skipped against the live workspace database unless `ALLOW_DB_TEST_RESET=true` is set on an isolated test database.
- Authenticated `/dashboard` and `/test-tools` interactive flows require completing Google Sign-In in the browser.
