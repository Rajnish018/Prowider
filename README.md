# Prowider — Lead Distribution & Quota Management Platform

A full-stack lead generation and automatic distribution platform built with **Next.js App Router**, **Express**, **TypeScript**, **PostgreSQL (Cloud SQL)**, **Drizzle ORM**, and **Firebase Google Sign-In**.

> The frontend uses Next.js file-based App Router routes. Express (`server.ts`) remains a separately deployable API service, retaining the established Drizzle/PostgreSQL domain logic and API contract. Next rewrites `/api/*` to `BACKEND_URL` so browser requests remain same-origin.

## Features Implemented

1. **Public customer enquiry (`/request-service`)**
   - Five validated fields: `customerName`, `mobile`, `city`, `serviceId` (no default preselection), and `description`.
   - Strict India-focused mobile normalization to canonical `+91XXXXXXXXXX`.
   - Rejects unknown fields (`422`) and duplicate `(mobile, service_id)` enquiries at the PostgreSQL unique index level (`409`).
   - Returns only safe confirmation details without leaking provider IDs or customer PII.
2. **Automatic distribution engine**
   - Routes each enquiry all-or-nothing to **exactly 3 eligible providers**.
   - **Service 1:** Mandatory `[1]`, ordered optional pool `[2, 3, 4]`, select 2.
   - **Service 2:** Mandatory `[5]`, ordered optional pool `[6, 7, 8]`, select 2.
   - **Service 3:** Mandatory `[1, 4]`, ordered optional pool `[2, 3, 5, 6, 7, 8]`, select 1.
   - Persistent round-robin cursor (`rotation_states.next_index`) per service; never advances on pending or rollback.
   - Shared monthly quota of **10 leads per provider** across all services.
   - Inactive or exhausted mandatory providers produce `PENDING` with explicit reason (`MANDATORY_INACTIVE:...`, `MANDATORY_QUOTA_EXHAUSTED:...`, `INSUFFICIENT_ELIGIBLE_PROVIDERS`) and never substitute optional providers.
3. **Protected provider dashboard (`/dashboard`)**
   - Displays all eight provider sections simultaneously with service memberships, active/inactive state, subscription status, quota capacity/used/remaining, progress bar, and lifetime received count.
   - Paginated, DB-backed lead tables with customer name, mobile, city, service, description, and received timestamp.
   - Debounced search (250 ms), service filter, clear button, and page clamping.
   - Read from a single `repeatable read` read-only PostgreSQL transaction.
4. **Automatic polling updates**
   - Refreshes dashboard snapshot and visible filtered lead pages every **3 seconds** without full page reload.
   - Pauses when the tab is hidden and refetches on focus; retains last good snapshot with an error banner on refresh failure.
5. **Subscription checkout & signed webhook**
   - `POST /api/subscribe` creates or returns an existing `PENDING` payment (`99900` paise / INR 999, server-assigned). One pending payment per provider enforced by partial unique index.
   - `POST /api/webhook/payment-success` verifies raw-body **HMAC-SHA256** signatures (`X-Webhook-Timestamp` within ±300 s, `X-Webhook-Signature` 64-char lowercase hex, constant-time `timingSafeEqual`) **before** parsing JSON.
   - Full multi-layer idempotency: unique `event_id`, raw payload SHA-256 hash check (`409` on conflict), unique `gateway_payment_id`, terminal payment state (`SUCCEEDED`/`FAILED`), and unique `quota_periods.payment_id`.
   - `payment.succeeded` atomically activates a 30-day subscription, closes the current quota period preserving history, and creates a fresh `PAYMENT` quota period of 10. `payment.failed` is terminal and leaves quota/subscription unchanged.
6. **Reliability & concurrency safety**
   - All mutating business workflows acquire `SELECT id FROM "system_locks" WHERE id = 1 FOR UPDATE` as the first statement inside a PostgreSQL `read committed` transaction.
   - Conditional atomic quota increments enforce `used < 10 AND closed_at IS NULL AND ends_at > NOW()`.
   - Database CHECK constraints and partial unique indexes enforce structural integrity even outside application code.
7. **Durable notification failure & recovery**
   - One `notifications` outbox row is created atomically per assignment.
   - Post-commit dispatch runs in a separate row-locked transaction (`FOR UPDATE`) and records every attempt in `notification_attempts`.
   - Simulated email failures never roll back lead allocation; concurrent retries are idempotent (`SENT` returns a no-op).
8. **Protected test panel (`/test-tools`)**
   - Concurrent lead bursts (`1`, `10`, `20` parallel via `Promise.allSettled`) in unique or duplicate mode.
   - Pending checkout and signed webhook simulator (`success`, `failure`, `duplicate` with consume-then-replay check, and `invalid-signature`), plus recent durable event history.
   - Provider quota/activation controls, pending lead retry queue, deterministic fail-once notification test with attempt history and retry/retry-all, and live SQL integrity diagnostics.

## Explicit Assumptions & Tradeoffs

- **Quota window policy:** Uses a **rolling 30-day UTC entitlement period** per provider, shared across all three services. On expiry, the next allocation lazily closes the expired period and opens a new `ROLLOVER` period (the dashboard displays the effective fresh allowance immediately without mutating on GET). A verified `payment.succeeded` closes the open period immediately and starts a fresh 30-day `PAYMENT` allowance of 10. Thus no single period ever exceeds 10 assignments, while historical usage is preserved.
- **Active provider vs subscription:** Seeded providers start active (`is_active = true`) so enquiries route immediately. Subscription payment never overrides an explicitly deactivated provider.
- **Notification transport:** Simulated deterministically in PostgreSQL (no external email provider credentials required). The provider dashboard is the authoritative delivery surface.
- **Authentication:** Protected routes require a valid Google Sign-In Firebase ID token plus either a Firebase `admin: true` custom claim or a matching `ADMIN_EMAILS` allowlist entry. Authentication alone never grants administrator access.

## Environment Variables

Configure values from `.env.example`. `NEXT_PUBLIC_*` Firebase values are browser-safe; database and webhook values must be set only on the API service.

- `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME` — runtime PostgreSQL connection parameters (Object Method via `pg.Pool`).
- `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD` — schema push credentials used by `src/db/drizzle.config.ts`.
- `PAYMENT_WEBHOOK_SECRET` — high-entropy HMAC-SHA256 shared secret (generate with `openssl rand -hex 32`). It is mandatory in production.
- `ADMIN_EMAILS` — comma-separated server-side administrator allowlist; Firebase custom claims are supported as an alternative.
- `SIMULATED_PAYMENT_AMOUNT_MINOR` — optional server-side subscription price in paise (default `99900`).

## Scripts

```bash
npm run dev               # Start both Next.js (3000) and Express API (3001)
npm run dev:web           # Start only Next.js on port 3000
npm run dev:api           # Start only Express API on port 3001
npm run build             # Production-build the Next.js frontend
npm start                 # Serve the Next.js production build
npm run start:api         # Run the Express API service
npm run lint              # TypeScript typecheck (tsc --noEmit)
npm run typecheck         # TypeScript typecheck (tsc --noEmit)
npm run db:seed           # Run idempotent PostgreSQL seed (src/db/seed.ts)
npm run db:generate       # Generate version-controlled Drizzle migrations
npm run db:migrate        # Apply Drizzle migrations
npm test                  # Run unit tests (tests/unit.test.ts)
npm run test:integration  # Run guarded PG integration tests (requires ALLOW_DB_TEST_RESET=true on an isolated test DB)
npm run check             # Run lint, typecheck, and unit tests
```

## Documentation

- Architecture & database schema: `docs/architecture.md`
- API reference: `docs/api.md`
- Verification evidence: `docs/test-evidence.md`

## Deployment

### 1. Database

Create a Neon production branch/database. Use its **direct** (non-`-pooler`) connection URL as `DATABASE_DIRECT_URL` and run, from a trusted machine:

```bash
npm run db:migrate
npm run db:seed
```

Use the Neon **pooled** URL as `DATABASE_URL` only for the running API.

### 2. Express API: Render or Cloud Run

- **Render:** create a Blueprint from this repository; [render.yaml](render.yaml) supplies the build/start commands. Add `DATABASE_URL`, `FIREBASE_PROJECT_ID`, `ADMIN_EMAILS`, and `PAYMENT_WEBHOOK_SECRET` as secret environment variables.
- **Cloud Run:** build and deploy the included [Dockerfile](Dockerfile). Cloud Run supplies `PORT`; set the same four secret environment variables in the Cloud Run service configuration.

The API URL must be public HTTPS, for example `https://prowider-api.onrender.com`.

### 3. Next.js frontend: Vercel

Import the repository into Vercel. Its included [vercel.json](vercel.json) uses `npm run build`. Set these Vercel environment variables:

```text
BACKEND_URL=https://your-api-host.example
NEXT_PUBLIC_FIREBASE_API_KEY=...
NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=...
NEXT_PUBLIC_FIREBASE_PROJECT_ID=...
NEXT_PUBLIC_FIREBASE_APP_ID=...
```

After Vercel deploys, add its hostname (for example `your-project.vercel.app`) to Firebase Authentication → Settings → Authorized domains. Do not expose `DATABASE_URL`, `ADMIN_EMAILS`, or `PAYMENT_WEBHOOK_SECRET` to Vercel/browser variables.

Do not set `ALLOW_DB_TEST_RESET` outside an isolated integration-test database.

## Known Limitations

- Notification delivery is simulated locally in PostgreSQL rather than dispatched over SMTP/SendGrid.
- Payment processing is simulated with HMAC-signed callbacks rather than a live payment gateway.
- Serialization uses a single `system_locks` row (`id = 1`) for predictable cross-service correctness across 8 providers and 20+ concurrent requests; much larger multi-tenant workloads would migrate to ordered per-service/per-provider locks.
- Admin login uses Firebase Google Sign-In provided by the AI Studio environment rather than a custom email/password session cookie table.
