import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { quotaPeriods, subscriptions } from '../db/schema.ts';
import { AppError } from '../lib/errors.ts';
import { signWebhookPayload } from '../lib/webhook-signature.ts';
import type {
  InvariantDiagnosticsResult,
  TestLeadsResult,
  TestPaymentResult,
} from '../types/api.ts';
import { createEnquiry } from './leads.ts';
import { listNotificationIdsForLead } from './notifications.ts';
import {
  createOrGetPendingPayment,
  processSignedPaymentWebhook,
} from './payments.ts';
import { computeEffectiveQuotaView, computeEffectiveSubscriptionView } from './quota.ts';

function generateSyntheticMobile(): string {
  // Valid 10-digit Indian mobile number starting with 9, 8, or 7
  const prefixes = ['9', '8', '7'];
  const prefix = prefixes[randomBytes(1)[0]! % prefixes.length]!;
  const num = randomBytes(5).readUIntBE(0, 5) % 1_000_000_000;
  return `+91${prefix}${String(num).padStart(9, '0')}`;
}

export async function runParallelTestLeads(
  count: 1 | 10 | 20,
  serviceId: 1 | 2 | 3,
  mode: 'unique' | 'duplicate',
): Promise<TestLeadsResult> {
  const startedAt = Date.now();
  const sharedDuplicateMobile = mode === 'duplicate' ? generateSyntheticMobile() : '';
  const batchTag = randomBytes(2).toString('hex').toUpperCase();
  const cities = ['Surat', 'Mumbai', 'Pune', 'Bengaluru', 'Ahmedabad', 'Jaipur'];

  const tasks = Array.from({ length: count }, (_, idx) => {
    const mobile = mode === 'duplicate' ? sharedDuplicateMobile : generateSyntheticMobile();
    const city = cities[idx % cities.length]!;
    return (async () => {
      try {
        const res = await createEnquiry({
          customerName: `Test Customer ${batchTag}-${idx + 1}`,
          mobile,
          city,
          serviceId,
          description: `Synthetic concurrent test enquiry #${idx + 1} for Service ${serviceId} (batch ${batchTag}).`,
        });
        return {
          index: idx + 1,
          mobile,
          httpStatus: 201,
          status: res.status,
          leadId: res.leadId,
          pendingReason: res.pendingReason,
          recipients: res.recipientProviderIds,
        };
      } catch (err) {
        if (err instanceof AppError) {
          return {
            index: idx + 1,
            mobile,
            httpStatus: err.statusCode,
            status: err.statusCode === 409 ? ('DUPLICATE' as const) : ('ERROR' as const),
            code: err.code,
            message: err.message,
          };
        }
        return {
          index: idx + 1,
          mobile,
          httpStatus: 500,
          status: 'ERROR' as const,
          code: 'INTERNAL_ERROR',
          message: err instanceof Error ? err.message : 'Unexpected error',
        };
      }
    })();
  });

  const settled = await Promise.allSettled(tasks);
  const results = settled.map((s, idx) => {
    if (s.status === 'fulfilled') return s.value;
    return {
      index: idx + 1,
      mobile: 'unknown',
      httpStatus: 500,
      status: 'ERROR' as const,
      code: 'PROMISE_REJECTED',
      message: s.reason instanceof Error ? s.reason.message : 'Request failed',
    };
  });

  const counts = {
    allocated: 0,
    pending: 0,
    duplicate: 0,
    error: 0,
  };
  for (const r of results) {
    if (r.status === 'ALLOCATED') counts.allocated += 1;
    else if (r.status === 'PENDING') counts.pending += 1;
    else if (r.status === 'DUPLICATE') counts.duplicate += 1;
    else counts.error += 1;
  }

  return {
    serviceId,
    mode,
    requestedCount: count,
    elapsedMs: Date.now() - startedAt,
    counts,
    results,
  };
}

async function readProviderState(providerId: number) {
  const now = new Date();
  const [periodRow] = await db
    .select({
      id: quotaPeriods.id,
      providerId: quotaPeriods.providerId,
      startsAt: quotaPeriods.startsAt,
      endsAt: quotaPeriods.endsAt,
      closedAt: quotaPeriods.closedAt,
      capacity: quotaPeriods.capacity,
      used: quotaPeriods.used,
      source: quotaPeriods.source,
      paymentId: quotaPeriods.paymentId,
    })
    .from(quotaPeriods)
    .where(and(eq(quotaPeriods.providerId, providerId), isNull(quotaPeriods.closedAt)))
    .limit(1);

  const [subRow] = await db
    .select({
      status: subscriptions.status,
      activeFrom: subscriptions.activeFrom,
      activeUntil: subscriptions.activeUntil,
    })
    .from(subscriptions)
    .where(eq(subscriptions.providerId, providerId))
    .limit(1);

  const q = computeEffectiveQuotaView(periodRow, now);
  const s = computeEffectiveSubscriptionView(subRow, now);
  return {
    quotaUsed: q.used,
    quotaRemaining: q.remaining,
    subscriptionStatus: s.effectiveStatus,
  };
}

export async function runPaymentWebhookScenario(
  providerId: number,
  scenario: 'success' | 'failure' | 'duplicate' | 'invalid-signature',
): Promise<TestPaymentResult> {
  const before = await readProviderState(providerId);
  const payment = await createOrGetPendingPayment(providerId);
  const eventId = `evt_${randomUUID()}`;
  const gatewayPaymentId = `sim_${randomUUID()}`;
  const eventType = scenario === 'failure' ? 'payment.failed' : 'payment.succeeded';

  const payloadObj = {
    eventId,
    type: eventType,
    paymentId: payment.id,
    providerId,
    gatewayPaymentId,
    amountMinor: payment.amountMinor,
    currency: payment.currency,
  };

  const rawBody = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const ts = Math.floor(Date.now() / 1000);

  if (scenario === 'invalid-signature') {
    const wrongSecret = randomBytes(32).toString('hex');
    const signed = signWebhookPayload(rawBody, ts, wrongSecret);
    const res = await processSignedPaymentWebhook(rawBody, signed.timestamp, signed.signature);
    const after = await readProviderState(providerId);
    return {
      scenario,
      providerId,
      paymentId: payment.id,
      eventId,
      httpStatus: res.httpStatus,
      outcome: res.outcome,
      duplicate: res.duplicate,
      message: res.message,
      before,
      after,
      paymentStatus: 'PENDING',
    };
  }

  const signed = signWebhookPayload(rawBody, ts);
  const firstRes = await processSignedPaymentWebhook(rawBody, signed.timestamp, signed.signature);

  if (scenario === 'duplicate') {
    // Consume at least 1 lead slot for this provider when eligible to prove replay never resets used count
    const serviceForProvider =
      providerId === 1 || providerId === 2 || providerId === 3 || providerId === 4 ? 1 : 2;
    let stateBeforeReplay = await readProviderState(providerId);
    for (let attempt = 0; attempt < 2 && stateBeforeReplay.quotaUsed === 0; attempt += 1) {
      try {
        const consumed = await createEnquiry({
          customerName: `Replay Check P${providerId}-${attempt + 1}`,
          mobile: generateSyntheticMobile(),
          city: 'Surat',
          serviceId: serviceForProvider,
          description: `Post-payment quota consumption check before replaying duplicate webhook ${eventId}.`,
        });
        if (consumed.status !== 'ALLOCATED') break;
      } catch {
        break;
      }
      stateBeforeReplay = await readProviderState(providerId);
    }
    const freshTs = Math.floor(Date.now() / 1000);
    const replaySigned = signWebhookPayload(rawBody, freshTs);
    const replayRes = await processSignedPaymentWebhook(
      rawBody,
      replaySigned.timestamp,
      replaySigned.signature,
    );
    const after = await readProviderState(providerId);

    return {
      scenario,
      providerId,
      paymentId: payment.id,
      eventId,
      httpStatus: replayRes.httpStatus,
      outcome: replayRes.outcome,
      duplicate: replayRes.duplicate,
      message: replayRes.message,
      before,
      after,
      paymentStatus: replayRes.paymentStatus ?? firstRes.paymentStatus ?? 'SUCCEEDED',
      replayDetail: {
        httpStatus: replayRes.httpStatus,
        duplicate: replayRes.duplicate,
        outcome: replayRes.outcome,
        consumedBeforeReplay: stateBeforeReplay.quotaUsed,
        usedAfterReplay: after.quotaUsed,
        remainingAfterReplay: after.quotaRemaining,
      },
    };
  }

  const after = await readProviderState(providerId);
  return {
    scenario,
    providerId,
    paymentId: payment.id,
    eventId,
    httpStatus: firstRes.httpStatus,
    outcome: firstRes.outcome,
    duplicate: firstRes.duplicate,
    message: firstRes.message,
    before,
    after,
    paymentStatus: firstRes.paymentStatus ?? (scenario === 'failure' ? 'FAILED' : 'SUCCEEDED'),
  };
}

export async function createNotificationFailureTest(serviceId: 1 | 2 | 3 = 1) {
  const result = await createEnquiry(
    {
      customerName: 'Notification Recovery Test',
      mobile: generateSyntheticMobile(),
      city: 'Surat',
      serviceId,
      description: 'Synthetic enquiry created to test durable notification failure and safe retry.',
    },
    { simulateFailuresOnFirst: 1 },
  );

  const notificationIds = await listNotificationIdsForLead(result.leadId);
  return {
    leadId: result.leadId,
    status: result.status,
    pendingReason: result.pendingReason,
    recipientProviderIds: result.recipientProviderIds,
    notificationIds,
    message:
      result.status === 'ALLOCATED'
        ? 'Lead allocated to 3 providers. The first notification failed deterministically on attempt 1 and can be retried below.'
        : `Lead saved as PENDING (${result.pendingReason}). Renew quota or reactivate providers before testing notification failure.`,
  };
}

/**
 * Runs the 3 SQL integrity checks from section 14 of the Prowider specification.
 * All three result arrays must be empty for a healthy database.
 */
export async function runInvariantDiagnostics(): Promise<InvariantDiagnosticsResult> {
  const leadRes = await db.execute<{
    id: string;
    status: string;
    assignment_count: string;
  }>(sql`
    SELECT l.id, l.status, COUNT(a.id)::text AS assignment_count
    FROM "leads" l
    LEFT JOIN "lead_assignments" a ON a."lead_id" = l.id
    GROUP BY l.id, l.status
    HAVING (l.status = 'ALLOCATED' AND COUNT(a.id) <> 3)
        OR (l.status = 'PENDING' AND COUNT(a.id) <> 0)
  `);

  const quotaRes = await db.execute<{
    id: string;
    used: number;
    assignment_count: string;
  }>(sql`
    SELECT q.id, q.used, COUNT(a.id)::text AS assignment_count
    FROM "quota_periods" q
    LEFT JOIN "lead_assignments" a ON a."quota_period_id" = q.id
    GROUP BY q.id, q.used
    HAVING q.used <> COUNT(a.id) OR q.used > 10 OR q.used < 0
  `);

  const crossRes = await db.execute<{
    id: string;
    assignment_provider_id: number;
    period_provider_id: number;
  }>(sql`
    SELECT a.id, a."provider_id" AS assignment_provider_id, q."provider_id" AS period_provider_id
    FROM "lead_assignments" a
    JOIN "quota_periods" q ON q.id = a."quota_period_id"
    WHERE a."provider_id" <> q."provider_id"
  `);

  const leadAssignmentMismatches = leadRes.rows.map((r) => ({
    leadId: r.id,
    status: r.status,
    assignmentCount: Number(r.assignment_count),
  }));
  const quotaUsageMismatches = quotaRes.rows.map((r) => ({
    quotaPeriodId: r.id,
    used: Number(r.used),
    assignmentCount: Number(r.assignment_count),
  }));
  const crossProviderPeriodMismatches = crossRes.rows.map((r) => ({
    assignmentId: r.id,
    assignmentProviderId: Number(r.assignment_provider_id),
    periodProviderId: Number(r.period_provider_id),
  }));

  return {
    checkedAt: new Date().toISOString(),
    healthy:
      leadAssignmentMismatches.length === 0 &&
      quotaUsageMismatches.length === 0 &&
      crossProviderPeriodMismatches.length === 0,
    leadAssignmentMismatches,
    quotaUsageMismatches,
    crossProviderPeriodMismatches,
  };
}
