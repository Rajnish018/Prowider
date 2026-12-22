import { and, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import type { DbTransaction } from '../db/index.ts';
import { quotaPeriods, type QuotaSource } from '../db/schema.ts';
import { QUOTA_CAPACITY, QUOTA_PERIOD_MS } from '../db/seed-data.ts';
import { AppError } from '../lib/errors.ts';
import type { ProviderQuotaSummary, ProviderSubscriptionSummary } from '../types/api.ts';

export interface QuotaPeriodRow {
  id: string;
  providerId: number;
  startsAt: Date;
  endsAt: Date;
  closedAt: Date | null;
  capacity: number;
  used: number;
  source: QuotaSource;
  paymentId: string | null;
}

/**
 * Inside an already-locked business transaction, retrieves the provider's single
 * open quota period. If none exists or if the open period has expired as of `now`,
 * closes the expired period at its original endsAt and creates a fresh 30-day
 * period with used=0 and capacity=10.
 */
export async function ensureEffectiveOpenPeriod(
  tx: DbTransaction,
  providerId: number,
  now: Date,
): Promise<QuotaPeriodRow> {
  const openRows = await tx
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

  const openPeriod = openRows[0];

  if (openPeriod && openPeriod.endsAt.getTime() > now.getTime()) {
    return openPeriod;
  }

  let source: QuotaSource = 'INITIAL';

  if (openPeriod) {
    source = 'ROLLOVER';
    const closeAt =
      openPeriod.endsAt.getTime() >= openPeriod.startsAt.getTime() ? openPeriod.endsAt : now;
    await tx
      .update(quotaPeriods)
      .set({ closedAt: closeAt })
      .where(and(eq(quotaPeriods.id, openPeriod.id), isNull(quotaPeriods.closedAt)));
  }

  const endsAt = new Date(now.getTime() + QUOTA_PERIOD_MS);
  const inserted = await tx
    .insert(quotaPeriods)
    .values({
      providerId,
      startsAt: now,
      endsAt,
      capacity: QUOTA_CAPACITY,
      used: 0,
      source,
    })
    .returning({
      id: quotaPeriods.id,
      providerId: quotaPeriods.providerId,
      startsAt: quotaPeriods.startsAt,
      endsAt: quotaPeriods.endsAt,
      closedAt: quotaPeriods.closedAt,
      capacity: quotaPeriods.capacity,
      used: quotaPeriods.used,
      source: quotaPeriods.source,
      paymentId: quotaPeriods.paymentId,
    });

  if (!inserted[0]) {
    throw new AppError(500, 'QUOTA_PERIOD_CREATE_FAILED', 'Failed to create quota period.');
  }

  return inserted[0];
}

/**
 * Conditional atomic increment ensuring used never exceeds capacity (10),
 * period is still open, and period has not expired.
 */
export async function incrementPeriodUsageOrThrow(
  tx: DbTransaction,
  periodId: string,
  now: Date,
): Promise<void> {
  const updated = await tx
    .update(quotaPeriods)
    .set({ used: sql`${quotaPeriods.used} + 1` })
    .where(
      and(
        eq(quotaPeriods.id, periodId),
        lt(quotaPeriods.used, QUOTA_CAPACITY),
        isNull(quotaPeriods.closedAt),
        gt(quotaPeriods.endsAt, now),
      ),
    )
    .returning({ id: quotaPeriods.id });

  if (updated.length !== 1) {
    throw new AppError(
      500,
      'QUOTA_INCREMENT_FAILED',
      'Atomic quota increment failed; transaction rolled back.',
    );
  }
}

/**
 * Read-only computation of effective quota for dashboard GET endpoints.
 * Shows fresh allowance of 10 remaining if open period has expired, with zero write side effects.
 */
export function computeEffectiveQuotaView(
  openPeriod: QuotaPeriodRow | undefined,
  now: Date,
): ProviderQuotaSummary {
  if (!openPeriod) {
    return {
      periodId: null,
      capacity: QUOTA_CAPACITY,
      used: 0,
      remaining: QUOTA_CAPACITY,
      startsAt: null,
      endsAt: null,
      source: null,
      isExpiredEffective: true,
    };
  }

  const expired = openPeriod.endsAt.getTime() <= now.getTime();
  if (expired) {
    return {
      periodId: openPeriod.id,
      capacity: QUOTA_CAPACITY,
      used: 0,
      remaining: QUOTA_CAPACITY,
      startsAt: openPeriod.startsAt.toISOString(),
      endsAt: openPeriod.endsAt.toISOString(),
      source: 'ROLLOVER',
      isExpiredEffective: true,
    };
  }

  return {
    periodId: openPeriod.id,
    capacity: openPeriod.capacity,
    used: openPeriod.used,
    remaining: Math.max(0, openPeriod.capacity - openPeriod.used),
    startsAt: openPeriod.startsAt.toISOString(),
    endsAt: openPeriod.endsAt.toISOString(),
    source: openPeriod.source,
    isExpiredEffective: false,
  };
}

export function computeEffectiveSubscriptionView(
  sub:
    | {
        status: 'INACTIVE' | 'ACTIVE';
        activeFrom: Date | null;
        activeUntil: Date | null;
      }
    | undefined,
  now: Date,
): ProviderSubscriptionSummary {
  if (!sub) {
    return {
      storedStatus: 'INACTIVE',
      effectiveStatus: 'INACTIVE',
      activeFrom: null,
      activeUntil: null,
    };
  }
  const active =
    sub.status === 'ACTIVE' &&
    sub.activeUntil !== null &&
    sub.activeUntil.getTime() > now.getTime();

  return {
    storedStatus: sub.status,
    effectiveStatus: active ? 'ACTIVE' : 'INACTIVE',
    activeFrom: sub.activeFrom ? sub.activeFrom.toISOString() : null,
    activeUntil: sub.activeUntil ? sub.activeUntil.toISOString() : null,
  };
}
