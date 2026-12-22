# Prowider — Architecture & Database Design

## High-Level Flow

```mermaid
flowchart TD
    A[Public /request-service] --> B[POST /api/leads]
    B --> C[Zod Validation + Mobile Normalization]
    C --> D[PostgreSQL Transaction + system_locks FOR UPDATE]
    D --> E[Allocate 3 Providers + Atomic Quota + Cursor + Outbox]
    D --> F[Save PENDING + Reason]
    E --> G[(Cloud SQL PostgreSQL)]
    F --> G
    E --> H[Post-Commit Notification Transaction]
    H --> G
    I[Protected /dashboard] --> J[3s Polling: Repeatable Read Snapshot]
    J --> G
    K[Protected /test-tools] --> L[Checkout & Signed Webhook Simulator]
    L --> M[Raw-Body HMAC Verification + Locked Transaction]
    M --> G
```

## Core Tables (`src/db/schema.ts`)

| Table | Purpose | Key Constraints / Indexes |
|---|---|---|
| `system_locks` | Singleton row (`id = 1`) serialized with `FOR UPDATE` | PK `id` |
| `services` | Seeded services 1–3 | PK `id`, unique `name` |
| `providers` | Seeded providers 1–8 | PK `id`, unique `name`, unique `email`, `is_active` |
| `provider_services` | Service memberships & optional round-robin order | PK `(provider_id, service_id)`, unique `(service_id, optional_order)`, CHECK `membership_order` |
| `rotation_states` | Durable zero-based cursor per service | PK `service_id`, CHECK `nonnegative_cursor` |
| `leads` | Customer enquiries & state | Unique `(mobile, service_id)`, CHECK `lead_state_consistency` |
| `quota_periods` | Rolling 30-day capacity entitlements | Partial unique `one_open_period_per_provider`, unique `payment_id`, CHECK `quota_bounds` (`capacity = 10`, `0 <= used <= 10`), CHECK `quota_dates` |
| `lead_assignments` | Durable delivery records to providers | Unique `(lead_id, provider_id)`, index `(provider_id, received_at, id)` |
| `subscriptions` | Provider subscription validity | PK `provider_id`, effective status checks `active_until > NOW()` |
| `payments` | Simulated subscription checkouts | Partial unique `one_pending_payment_per_provider`, unique `gateway_payment_id`, CHECK `positive_amount` |
| `payment_events` | Durable authenticated webhook audit log | Unique `event_id`, index `(payment_id, received_at)` |
| `notifications` | Durable per-assignment outbox | Unique `assignment_id`, CHECK `notification_counters` |
| `notification_attempts` | Append-only delivery attempt history | Unique `(notification_id, attempt_number)` |
| `admin_users` | Synchronized Firebase Auth admin users | Unique `uid`, unique `email` |

## Concurrency Strategy

1. Every mutating business workflow (`createEnquiry`, `retryPendingLead`, `toggleProviderActive`, `createOrGetPendingPayment`, `processSignedPaymentWebhook`, `runIdempotentSeed`) runs inside `withBusinessTransaction`, which acquires `SELECT id FROM "system_locks" WHERE id = 1 FOR UPDATE` as its **first statement** under `READ COMMITTED`.
2. This prevents cross-service quota races (for example, Provider 1 serving both Service 1 and Service 3 simultaneously), prevents cursor drift, and serializes payment renewals against concurrent lead allocations.
3. Quota increments use a conditional update (`used < 10 AND closed_at IS NULL AND ends_at > NOW()`) verifying affected row count = 1, backed by the PostgreSQL `quota_bounds` CHECK constraint.
4. Dashboard polling reads inside `withConsistentRead` (`REPEATABLE READ`, `READ ONLY`) so counts, quotas, and lead rows come from one consistent snapshot without taking write locks.

## Webhook Security & Idempotency

1. `express.raw({ type: '*/*', limit: '64kb' })` is mounted **before** `express.json()` on `POST /api/webhook/payment-success`.
2. `verifyWebhookSignature` checks `X-Webhook-Timestamp` (±300 s window) and `X-Webhook-Signature` (64 lowercase hex chars) using `HMAC-SHA256(timestamp + "." + rawBody)` and `crypto.timingSafeEqual` on equal-length buffers **before** JSON parsing.
3. Unverified requests return `401` and never insert rows into `payment_events` or reserve an `event_id`.
4. Verified requests enforce four independent idempotency layers:
   - `payment_events.event_id` unique + SHA-256 `payload_hash` comparison (`200` duplicate ack when identical, `409` conflict when tampered).
   - `payments.gateway_payment_id` unique across all payments.
   - Terminal payment statuses (`SUCCEEDED`/`FAILED`) ignore distinct follow-up events with matching gateway ID (`IGNORED`) and reject mismatched ones (`409`).
   - `quota_periods.payment_id` unique so at most one quota period can ever be created per payment.

## Durable Notification Recovery

- One `notifications` row (`PENDING`) is inserted inside the allocation transaction alongside each `lead_assignments` row.
- After commit, `dispatchNotification` runs in a **separate short transaction**, locking the row with `SELECT ... FOR UPDATE`.
- If `status === 'SENT'`, concurrent retries return a safe `noOp: true` without duplicating attempts or assignments.
- Every real attempt appends one row to `notification_attempts` with a unique `(notification_id, attempt_number)` key.
