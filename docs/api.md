# Prowider — API Reference

All API responses send `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.

Response envelope:
- Success: `{ "ok": true, "data": { ... } }`
- Error: `{ "ok": false, "error": { "code": "...", "message": "...", "fieldErrors": { ... }, "requestId": "..." } }`

Protected endpoints require `Authorization: Bearer <Firebase ID Token>` verified server-side via `firebase-admin`. The verified token must also carry the Firebase custom claim `admin: true`, or its email must be present in the server-only `ADMIN_EMAILS` allowlist; otherwise the API returns `403 FORBIDDEN`.

## Public Endpoints

### `GET /api/services`
Returns the three seeded services ordered by `id`.

### `POST /api/leads`
Creates and attempts to allocate an enquiry atomically. Rejects unknown fields (`422`).

Request body:
```json
{
  "customerName": "Demo Customer",
  "mobile": "+91 99999 99999",
  "city": "Surat",
  "serviceId": 1,
  "description": "Need a service quotation for next week."
}
```

Status codes:
- `201`: Saved (`status: "ALLOCATED"` or `status: "PENDING"`).
- `400`: Malformed JSON.
- `409`: `DUPLICATE_ENQUIRY` (same normalized mobile + service).
- `422`: Validation error (including missing `serviceId` or unexpected fields).
- `503`: Transient database unavailability.

## Signed Webhook Endpoint

### `POST /api/webhook/payment-success`
Accepts raw canonical JSON bytes (max 64 KB) for both `payment.succeeded` and `payment.failed`.

Required headers:
- `X-Webhook-Timestamp`: Unix epoch seconds (±300 s of server clock).
- `X-Webhook-Signature`: Lowercase 64-char hex HMAC-SHA256 of `timestamp + "." + rawBody`.

Payload schema:
```json
{
  "eventId": "evt_<uuid>",
  "type": "payment.succeeded",
  "paymentId": "<uuid>",
  "providerId": 1,
  "gatewayPaymentId": "sim_<uuid>",
  "amountMinor": 99900,
  "currency": "INR"
}
```

Status codes:
- `200`: Applied, ignored (terminal payment), or acknowledged duplicate (`duplicate: true`).
- `401`: Invalid/missing/stale timestamp or signature mismatch.
- `404`: Payment not found.
- `409`: Event ID payload conflict or gateway ID reuse/mismatch.
- `422`: Invalid schema or mismatched provider/amount/currency.

## Protected Admin Endpoints

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/dashboard` | Repeatable-read snapshot of all 8 providers, quotas, subscriptions, rotation cursors, and first lead pages |
| `GET` | `/api/providers/:id/leads` | Paginated leads for one provider (`search`, `serviceId`, `page`, `pageSize` max 50) |
| `POST` | `/api/subscribe` | Create or return existing `PENDING` payment (`{ "providerId": 1..8 }`) |
| `GET` | `/api/admin/pending` | Paginated pending leads with `pendingReason` and `allocationAttempts` |
| `POST` | `/api/admin/leads/:id/retry` | Retry allocation on an existing lead under lock (idempotent if already allocated) |
| `GET` | `/api/admin/notifications` | Paginated outbox rows with attempt history (`status`: `ALL` \| `PENDING` \| `FAILED` \| `SENT`) |
| `POST` | `/api/admin/notifications/:id/retry` | Row-locked retry of one notification (`SENT` returns `noOp: true`) |
| `POST` | `/api/admin/notifications/retry-all` | Bounded batch retry of pending/failed notifications (max 50) |
| `GET` | `/api/admin/payment-events` | Recent durable webhook event history (max 30) |
| `PATCH` | `/api/admin/providers/:id` | Update provider eligibility (`{ "isActive": boolean }`) under business lock |
| `GET` | `/api/admin/diagnostics` | Execute the 3 SQL integrity checks across leads, quotas, and provider ownership |

## Protected Test Tool Endpoints

| Method | Route | Purpose |
|---|---|---|
| `POST` | `/api/test/leads` | Run `1`, `10`, or `20` parallel independent submissions (`serviceId`, `mode`: `unique` \| `duplicate`) |
| `POST` | `/api/test/payments` | Run signed webhook scenarios (`providerId`, `scenario`: `success` \| `failure` \| `duplicate` \| `invalid-signature`) |
| `POST` | `/api/test/notification-failure` | Create a synthetic lead whose first assignment notification fails on attempt 1 |
