import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  paymentEvents,
  payments,
  providers,
  quotaPeriods,
  subscriptions,
} from '../db/schema.ts';
import { QUOTA_CAPACITY, QUOTA_PERIOD_MS } from '../db/seed-data.ts';
import { AppError } from '../lib/errors.ts';
import { withBusinessTransaction } from '../lib/transaction.ts';
import { webhookEventSchema } from '../lib/validation.ts';
import { verifyWebhookSignature } from '../lib/webhook-signature.ts';
import type { PaymentEventSummary } from '../types/api.ts';

export function getConfiguredPaymentAmountMinor(): number {
  const raw = process.env['SIMULATED_PAYMENT_AMOUNT_MINOR'];
  const parsed = raw ? Number(raw) : 99900;
  if (!Number.isInteger(parsed) || parsed <= 0) return 99900;
  return parsed;
}

export async function createOrGetPendingPayment(providerId: number): Promise<{
  id: string;
  providerId: number;
  amountMinor: number;
  currency: string;
  status: 'PENDING';
  createdAt: string;
  existing: boolean;
}> {
  return withBusinessTransaction(async (tx) => {
    const prov = await tx
      .select({ id: providers.id })
      .from(providers)
      .where(eq(providers.id, providerId))
      .limit(1);

    if (prov.length !== 1) {
      throw new AppError(404, 'PROVIDER_NOT_FOUND', `Provider ${providerId} not found.`);
    }

    const existing = await tx
      .select({
        id: payments.id,
        providerId: payments.providerId,
        amountMinor: payments.amountMinor,
        currency: payments.currency,
        status: payments.status,
        createdAt: payments.createdAt,
      })
      .from(payments)
      .where(and(eq(payments.providerId, providerId), eq(payments.status, 'PENDING')))
      .limit(1);

    if (existing[0]) {
      return {
        id: existing[0].id,
        providerId: existing[0].providerId,
        amountMinor: existing[0].amountMinor,
        currency: existing[0].currency,
        status: 'PENDING',
        createdAt: existing[0].createdAt.toISOString(),
        existing: true,
      };
    }

    const inserted = await tx
      .insert(payments)
      .values({
        providerId,
        amountMinor: getConfiguredPaymentAmountMinor(),
        currency: 'INR',
        status: 'PENDING',
      })
      .returning({
        id: payments.id,
        providerId: payments.providerId,
        amountMinor: payments.amountMinor,
        currency: payments.currency,
        status: payments.status,
        createdAt: payments.createdAt,
      });

    const row = inserted[0];
    if (!row) {
      throw new AppError(500, 'PAYMENT_CREATE_FAILED', 'Could not create pending payment.');
    }

    return {
      id: row.id,
      providerId: row.providerId,
      amountMinor: row.amountMinor,
      currency: row.currency,
      status: 'PENDING',
      createdAt: row.createdAt.toISOString(),
      existing: false,
    };
  });
}

export interface WebhookProcessingResult {
  httpStatus: number;
  ok: boolean;
  code: string;
  message: string;
  duplicate: boolean;
  processed: boolean;
  outcome: 'APPLIED' | 'IGNORED' | 'REJECTED' | 'SIGNATURE_INVALID';
  eventId?: string;
  paymentId?: string;
  paymentStatus?: 'PENDING' | 'SUCCEEDED' | 'FAILED';
}

/**
 * Exact raw-body webhook verification and atomic processing used by both
 * POST /api/webhook/payment-success and the protected payment simulator.
 */
export async function processSignedPaymentWebhook(
  rawBody: Buffer,
  timestampHeader: string | undefined,
  signatureHeader: string | undefined,
  options?: { nowSeconds?: number; secret?: string },
): Promise<WebhookProcessingResult> {
  if (rawBody.length > 65536) {
    return {
      httpStatus: 400,
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Webhook payload exceeds maximum allowed size.',
      duplicate: false,
      processed: false,
      outcome: 'REJECTED',
    };
  }

  // Step 0: Verify HMAC-SHA256 signature and timestamp BEFORE parsing JSON.
  const sigResult = verifyWebhookSignature(rawBody, timestampHeader, signatureHeader, options);
  if (!sigResult.ok) {
    return {
      httpStatus: 401,
      ok: false,
      code: sigResult.code,
      message: sigResult.message,
      duplicate: false,
      processed: false,
      outcome: 'SIGNATURE_INVALID',
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return {
      httpStatus: 400,
      ok: false,
      code: 'MALFORMED_JSON',
      message: 'Webhook body is not valid JSON.',
      duplicate: false,
      processed: false,
      outcome: 'REJECTED',
    };
  }

  const parsedEvent = webhookEventSchema.safeParse(parsedJson);
  if (!parsedEvent.success) {
    return {
      httpStatus: 422,
      ok: false,
      code: 'INVALID_EVENT_SCHEMA',
      message: 'Webhook payload does not match the expected schema.',
      duplicate: false,
      processed: false,
      outcome: 'REJECTED',
    };
  }

  const event = parsedEvent.data;
  const payloadHash = sigResult.payloadHash;

  return withBusinessTransaction(async (tx) => {
    const timeRes = await tx.execute<{ now: Date }>(sql`SELECT clock_timestamp() AS now`);
    const now = timeRes.rows[0]?.now ? new Date(timeRes.rows[0].now) : new Date();

    // 1. Check existing event by eventId
    const existingEventRows = await tx
      .select({
        id: paymentEvents.id,
        eventId: paymentEvents.eventId,
        paymentId: paymentEvents.paymentId,
        payloadHash: paymentEvents.payloadHash,
        outcome: paymentEvents.outcome,
        reason: paymentEvents.reason,
      })
      .from(paymentEvents)
      .where(eq(paymentEvents.eventId, event.eventId))
      .limit(1);

    const existingEvent = existingEventRows[0];
    if (existingEvent) {
      if (
        existingEvent.payloadHash === payloadHash &&
        existingEvent.paymentId === event.paymentId
      ) {
        const payRow = await tx
          .select({ status: payments.status })
          .from(payments)
          .where(eq(payments.id, event.paymentId))
          .limit(1);

        if (existingEvent.outcome === 'REJECTED') {
          return {
            httpStatus: 422,
            ok: false,
            code: existingEvent.reason ?? 'EVENT_REJECTED',
            message: 'Duplicate of a previously rejected webhook event.',
            duplicate: true,
            processed: false,
            outcome: 'REJECTED' as const,
            eventId: event.eventId,
            paymentId: event.paymentId,
            paymentStatus: payRow[0]?.status,
          };
        }

        return {
          httpStatus: 200,
          ok: true,
          code: 'DUPLICATE_EVENT',
          message: 'Webhook event already processed; no changes applied.',
          duplicate: true,
          processed: false,
          outcome: existingEvent.outcome,
          eventId: event.eventId,
          paymentId: event.paymentId,
          paymentStatus: payRow[0]?.status,
        };
      }

      return {
        httpStatus: 409,
        ok: false,
        code: 'EVENT_ID_CONFLICT',
        message: 'Event ID was already received with a different payload or payment ID.',
        duplicate: false,
        processed: false,
        outcome: 'REJECTED' as const,
        eventId: event.eventId,
        paymentId: event.paymentId,
      };
    }

    // 2. Read payment and validate business invariants
    const paymentRows = await tx
      .select({
        id: payments.id,
        providerId: payments.providerId,
        amountMinor: payments.amountMinor,
        currency: payments.currency,
        status: payments.status,
        gatewayPaymentId: payments.gatewayPaymentId,
      })
      .from(payments)
      .where(eq(payments.id, event.paymentId))
      .limit(1);

    const payment = paymentRows[0];
    if (!payment) {
      return {
        httpStatus: 404,
        ok: false,
        code: 'PAYMENT_NOT_FOUND',
        message: 'Referenced payment record does not exist.',
        duplicate: false,
        processed: false,
        outcome: 'REJECTED' as const,
        eventId: event.eventId,
        paymentId: event.paymentId,
      };
    }

    const rejectWithHistory = async (reason: string, message: string, status = 422) => {
      await tx.insert(paymentEvents).values({
        eventId: event.eventId,
        paymentId: payment.id,
        eventType: event.type,
        payloadHash,
        outcome: 'REJECTED',
        reason,
        receivedAt: now,
      });
      return {
        httpStatus: status,
        ok: false,
        code: reason,
        message,
        duplicate: false,
        processed: false,
        outcome: 'REJECTED' as const,
        eventId: event.eventId,
        paymentId: payment.id,
        paymentStatus: payment.status,
      };
    };

    if (payment.providerId !== event.providerId) {
      return rejectWithHistory('PROVIDER_MISMATCH', 'Event providerId does not match payment.');
    }
    if (payment.amountMinor !== event.amountMinor) {
      return rejectWithHistory('AMOUNT_MISMATCH', 'Event amountMinor does not match payment.');
    }
    if (payment.currency !== event.currency) {
      return rejectWithHistory('CURRENCY_MISMATCH', 'Event currency does not match payment.');
    }

    // Check gatewayPaymentId reuse across other payments
    const gatewayConflict = await tx
      .select({ id: payments.id })
      .from(payments)
      .where(eq(payments.gatewayPaymentId, event.gatewayPaymentId))
      .limit(1);

    if (gatewayConflict[0] && gatewayConflict[0].id !== payment.id) {
      return rejectWithHistory(
        'GATEWAY_ID_REUSED',
        'Gateway payment ID is already bound to another payment.',
        409,
      );
    }

    // 3. Already terminal payment (SUCCEEDED or FAILED) -> record IGNORED
    if (payment.status !== 'PENDING') {
      if (payment.gatewayPaymentId && payment.gatewayPaymentId !== event.gatewayPaymentId) {
        return rejectWithHistory(
          'TERMINAL_GATEWAY_ID_MISMATCH',
          'Terminal payment already has a different gatewayPaymentId.',
          409,
        );
      }

      await tx.insert(paymentEvents).values({
        eventId: event.eventId,
        paymentId: payment.id,
        eventType: event.type,
        payloadHash,
        outcome: 'IGNORED',
        reason: `PAYMENT_ALREADY_${payment.status}`,
        receivedAt: now,
      });

      return {
        httpStatus: 200,
        ok: true,
        code: 'PAYMENT_ALREADY_TERMINAL',
        message: `Payment is already ${payment.status}; event recorded and ignored.`,
        duplicate: false,
        processed: false,
        outcome: 'IGNORED' as const,
        eventId: event.eventId,
        paymentId: payment.id,
        paymentStatus: payment.status,
      };
    }

    // 4. Failed payment (terminal, no subscription or quota change)
    if (event.type === 'payment.failed') {
      await tx
        .update(payments)
        .set({
          status: 'FAILED',
          gatewayPaymentId: event.gatewayPaymentId,
          completedAt: now,
        })
        .where(and(eq(payments.id, payment.id), eq(payments.status, 'PENDING')));

      await tx.insert(paymentEvents).values({
        eventId: event.eventId,
        paymentId: payment.id,
        eventType: event.type,
        payloadHash,
        outcome: 'APPLIED',
        reason: 'MARKED_FAILED',
        receivedAt: now,
      });

      return {
        httpStatus: 200,
        ok: true,
        code: 'PAYMENT_FAILED_RECORDED',
        message: 'Payment marked FAILED. Subscription and quota remain unchanged.',
        duplicate: false,
        processed: true,
        outcome: 'APPLIED' as const,
        eventId: event.eventId,
        paymentId: payment.id,
        paymentStatus: 'FAILED',
      };
    }

    // 5. Succeeded payment: atomic status update + subscription active 30d + fresh quota period
    const activeUntil = new Date(now.getTime() + QUOTA_PERIOD_MS);

    await tx
      .update(payments)
      .set({
        status: 'SUCCEEDED',
        gatewayPaymentId: event.gatewayPaymentId,
        completedAt: now,
      })
      .where(and(eq(payments.id, payment.id), eq(payments.status, 'PENDING')));

    await tx
      .insert(subscriptions)
      .values({
        providerId: payment.providerId,
        status: 'ACTIVE',
        activeFrom: now,
        activeUntil,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: subscriptions.providerId,
        set: {
          status: 'ACTIVE',
          activeFrom: now,
          activeUntil,
          updatedAt: now,
        },
      });

    // Close existing open quota period preserving its used count
    const openRows = await tx
      .select({ id: quotaPeriods.id, startsAt: quotaPeriods.startsAt })
      .from(quotaPeriods)
      .where(and(eq(quotaPeriods.providerId, payment.providerId), isNull(quotaPeriods.closedAt)))
      .limit(1);

    if (openRows[0]) {
      const closedAt =
        now.getTime() >= openRows[0].startsAt.getTime() ? now : openRows[0].startsAt;
      await tx
        .update(quotaPeriods)
        .set({ closedAt })
        .where(eq(quotaPeriods.id, openRows[0].id));
    }

    await tx.insert(quotaPeriods).values({
      providerId: payment.providerId,
      startsAt: now,
      endsAt: activeUntil,
      capacity: QUOTA_CAPACITY,
      used: 0,
      source: 'PAYMENT',
      paymentId: payment.id,
    });

    await tx.insert(paymentEvents).values({
      eventId: event.eventId,
      paymentId: payment.id,
      eventType: event.type,
      payloadHash,
      outcome: 'APPLIED',
      reason: 'SUBSCRIPTION_RENEWED_QUOTA_RESET',
      receivedAt: now,
    });

    return {
      httpStatus: 200,
      ok: true,
      code: 'PAYMENT_APPLIED',
      message: 'Subscription activated and quota reset to 10 for the next 30 days.',
      duplicate: false,
      processed: true,
      outcome: 'APPLIED' as const,
      eventId: event.eventId,
      paymentId: payment.id,
      paymentStatus: 'SUCCEEDED',
    };
  });
}

export async function listRecentPaymentEvents(limit = 25): Promise<PaymentEventSummary[]> {
  const rows = await db
    .select({
      id: paymentEvents.id,
      eventId: paymentEvents.eventId,
      paymentId: paymentEvents.paymentId,
      eventType: paymentEvents.eventType,
      outcome: paymentEvents.outcome,
      reason: paymentEvents.reason,
      receivedAt: paymentEvents.receivedAt,
      providerId: payments.providerId,
      providerName: providers.name,
      paymentStatus: payments.status,
      amountMinor: payments.amountMinor,
      currency: payments.currency,
    })
    .from(paymentEvents)
    .innerJoin(payments, eq(paymentEvents.paymentId, payments.id))
    .innerJoin(providers, eq(payments.providerId, providers.id))
    .orderBy(desc(paymentEvents.receivedAt))
    .limit(Math.min(limit, 50));

  return rows.map((r) => ({
    ...r,
    receivedAt: r.receivedAt.toISOString(),
  }));
}
