import { asc, eq, inArray, sql } from 'drizzle-orm';
import type { DbTransaction } from '../db/index.ts';
import {
  leadAssignments,
  leads,
  notifications,
  providerServices,
  providers,
  rotationStates,
} from '../db/schema.ts';
import { RECIPIENTS_PER_LEAD } from '../db/seed-data.ts';
import { AppError } from '../lib/errors.ts';
import { ensureEffectiveOpenPeriod, incrementPeriodUsageOrThrow } from './quota.ts';

export interface AllocationInternalOptions {
  /** Test-only: simulate failure N times on the first assignment's notification row. */
  simulateFailuresOnFirst?: number;
  /** Test-only: throw after the first assignment write to verify atomic rollback. */
  faultInjectAfterFirstWrite?: boolean;
}

export interface AllocationOutcome {
  leadId: string;
  status: 'ALLOCATED' | 'PENDING';
  pendingReason: string | null;
  recipientProviderIds: number[];
  newNotificationIds: string[];
  alreadyAllocated: boolean;
}

/**
 * Core allocation algorithm executed strictly inside an already-locked
 * business transaction (`withBusinessTransaction`).
 *
 * Guarantees:
 * - All-or-nothing: exactly 3 recipients or 0 with explicit pending reason
 * - Mandatory providers are never substituted
 * - Persistent round-robin cursor advances ONLY on successful allocation
 * - Cursor never moves on pending or rollback
 * - One notification outbox row created atomically per assignment
 */
export async function allocateExistingLead(
  tx: DbTransaction,
  leadId: string,
  options?: AllocationInternalOptions,
): Promise<AllocationOutcome> {
  const leadRows = await tx
    .select({
      id: leads.id,
      serviceId: leads.serviceId,
      status: leads.status,
      pendingReason: leads.pendingReason,
      allocationAttempts: leads.allocationAttempts,
    })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);

  const lead = leadRows[0];
  if (!lead) {
    throw new AppError(404, 'LEAD_NOT_FOUND', 'Lead record was not found.');
  }

  const existingAssignments = await tx
    .select({ providerId: leadAssignments.providerId })
    .from(leadAssignments)
    .where(eq(leadAssignments.leadId, lead.id))
    .orderBy(asc(leadAssignments.providerId));

  if (lead.status === 'ALLOCATED') {
    if (existingAssignments.length !== RECIPIENTS_PER_LEAD) {
      throw new AppError(
        500,
        'INVARIANT_VIOLATION',
        'Allocated lead does not have exactly 3 assignments.',
      );
    }
    return {
      leadId: lead.id,
      status: 'ALLOCATED',
      pendingReason: null,
      recipientProviderIds: existingAssignments.map((a) => a.providerId),
      newNotificationIds: [],
      alreadyAllocated: true,
    };
  }

  if (existingAssignments.length > 0) {
    throw new AppError(
      500,
      'INVARIANT_VIOLATION',
      'Pending lead unexpectedly has existing assignments.',
    );
  }

  const memberships = await tx
    .select({
      providerId: providerServices.providerId,
      mandatory: providerServices.mandatory,
      optionalOrder: providerServices.optionalOrder,
    })
    .from(providerServices)
    .where(eq(providerServices.serviceId, lead.serviceId));

  const mandatoryIds = memberships
    .filter((m) => m.mandatory)
    .map((m) => m.providerId)
    .sort((a, b) => a - b);

  const optionalPool = memberships
    .filter((m) => !m.mandatory && m.optionalOrder !== null)
    .sort((a, b) => (a.optionalOrder ?? 0) - (b.optionalOrder ?? 0))
    .map((m) => m.providerId);

  if (mandatoryIds.length === 0 || mandatoryIds.length > RECIPIENTS_PER_LEAD || optionalPool.length === 0) {
    throw new AppError(
      500,
      'SERVICE_CONFIG_INVALID',
      `Service ${lead.serviceId} membership configuration is invalid.`,
    );
  }

  const rotationRows = await tx
    .select({ nextIndex: rotationStates.nextIndex })
    .from(rotationStates)
    .where(eq(rotationStates.serviceId, lead.serviceId))
    .limit(1);

  if (rotationRows.length !== 1) {
    throw new AppError(
      500,
      'ROTATION_STATE_MISSING',
      `Rotation state missing for service ${lead.serviceId}.`,
    );
  }

  const startIndex = rotationRows[0]!.nextIndex;
  if (startIndex < 0 || startIndex >= optionalPool.length) {
    throw new AppError(
      500,
      'ROTATION_CURSOR_OUT_OF_RANGE',
      `Rotation cursor out of range for service ${lead.serviceId}.`,
    );
  }

  // Canonical server time taken inside the lock
  const timeRes = await tx.execute<{ now: Date }>(sql`SELECT clock_timestamp() AS now`);
  const now = timeRes.rows[0]?.now ? new Date(timeRes.rows[0].now) : new Date();

  const candidateIds = Array.from(new Set([...mandatoryIds, ...optionalPool])).sort((a, b) => a - b);
  const providerRows = await tx
    .select({ id: providers.id, isActive: providers.isActive })
    .from(providers)
    .where(inArray(providers.id, candidateIds));

  const activeMap = new Map<number, boolean>();
  for (const p of providerRows) {
    activeMap.set(p.id, p.isActive);
  }

  // Materialize effective open quota period for all candidate providers
  const periodMap = new Map<number, { id: string; remaining: number }>();
  for (const providerId of candidateIds) {
    const period = await ensureEffectiveOpenPeriod(tx, providerId, now);
    periodMap.set(providerId, {
      id: period.id,
      remaining: period.capacity - period.used,
    });
  }

  // Check mandatory providers strictly — never substitute
  const inactiveMandatory: string[] = [];
  const exhaustedMandatory: string[] = [];
  for (const mId of mandatoryIds) {
    if (!activeMap.get(mId)) {
      inactiveMandatory.push(`P${mId}`);
    } else if ((periodMap.get(mId)?.remaining ?? 0) <= 0) {
      exhaustedMandatory.push(`P${mId}`);
    }
  }

  if (inactiveMandatory.length > 0 || exhaustedMandatory.length > 0) {
    const parts: string[] = [];
    if (inactiveMandatory.length > 0) {
      parts.push(`MANDATORY_INACTIVE:${inactiveMandatory.join(',')}`);
    }
    if (exhaustedMandatory.length > 0) {
      parts.push(`MANDATORY_QUOTA_EXHAUSTED:${exhaustedMandatory.join(',')}`);
    }
    const reason = parts.join(';');

    await tx
      .update(leads)
      .set({
        status: 'PENDING',
        pendingReason: reason,
        allocatedAt: null,
        allocationAttempts: sql`${leads.allocationAttempts} + 1`,
        updatedAt: now,
      })
      .where(eq(leads.id, lead.id));

    return {
      leadId: lead.id,
      status: 'PENDING',
      pendingReason: reason,
      recipientProviderIds: [],
      newNotificationIds: [],
      alreadyAllocated: false,
    };
  }

  // Select mandatory + optional via persistent round-robin cursor
  const selected: number[] = [...mandatoryIds];
  const selectedSet = new Set<number>(selected);
  let cursor = startIndex;
  let scanned = 0;

  while (selected.length < RECIPIENTS_PER_LEAD && scanned < optionalPool.length) {
    const candidateId = optionalPool[cursor]!;
    cursor = (cursor + 1) % optionalPool.length;
    scanned += 1;

    if (selectedSet.has(candidateId)) continue;
    if (!activeMap.get(candidateId)) continue;
    if ((periodMap.get(candidateId)?.remaining ?? 0) <= 0) continue;

    selected.push(candidateId);
    selectedSet.add(candidateId);
  }

  if (selected.length !== RECIPIENTS_PER_LEAD) {
    const reason = 'INSUFFICIENT_ELIGIBLE_PROVIDERS';
    await tx
      .update(leads)
      .set({
        status: 'PENDING',
        pendingReason: reason,
        allocatedAt: null,
        allocationAttempts: sql`${leads.allocationAttempts} + 1`,
        updatedAt: now,
      })
      .where(eq(leads.id, lead.id));

    return {
      leadId: lead.id,
      status: 'PENDING',
      pendingReason: reason,
      recipientProviderIds: [],
      newNotificationIds: [],
      alreadyAllocated: false,
    };
  }

  // Deterministically sort IDs for DB writes
  const orderedSelected = [...selected].sort((a, b) => a - b);
  const newNotificationIds: string[] = [];

  for (let i = 0; i < orderedSelected.length; i++) {
    const providerId = orderedSelected[i]!;
    const period = periodMap.get(providerId);
    if (!period) {
      throw new AppError(500, 'QUOTA_PERIOD_MISSING', `Quota period missing for provider ${providerId}.`);
    }

    await incrementPeriodUsageOrThrow(tx, period.id, now);

    const assignmentRows = await tx
      .insert(leadAssignments)
      .values({
        leadId: lead.id,
        providerId,
        quotaPeriodId: period.id,
        receivedAt: now,
      })
      .returning({ id: leadAssignments.id });

    const assignmentId = assignmentRows[0]?.id;
    if (!assignmentId) {
      throw new AppError(500, 'ASSIGNMENT_CREATE_FAILED', 'Failed to persist lead assignment.');
    }

    const failuresLeft =
      i === 0 && options?.simulateFailuresOnFirst && options.simulateFailuresOnFirst > 0
        ? options.simulateFailuresOnFirst
        : 0;

    const notifRows = await tx
      .insert(notifications)
      .values({
        assignmentId,
        status: 'PENDING',
        attempts: 0,
        simulateFailuresLeft: failuresLeft,
        updatedAt: now,
      })
      .returning({ id: notifications.id });

    if (notifRows[0]?.id) {
      newNotificationIds.push(notifRows[0].id);
    }

    if (i === 0 && options?.faultInjectAfterFirstWrite) {
      throw new AppError(500, 'FAULT_INJECTED', 'Simulated mid-transaction failure.');
    }
  }

  await tx
    .update(rotationStates)
    .set({ nextIndex: cursor, updatedAt: now })
    .where(eq(rotationStates.serviceId, lead.serviceId));

  await tx
    .update(leads)
    .set({
      status: 'ALLOCATED',
      pendingReason: null,
      allocatedAt: now,
      allocationAttempts: sql`${leads.allocationAttempts} + 1`,
      updatedAt: now,
    })
    .where(eq(leads.id, lead.id));

  return {
    leadId: lead.id,
    status: 'ALLOCATED',
    pendingReason: null,
    recipientProviderIds: orderedSelected,
    newNotificationIds,
    alreadyAllocated: false,
  };
}
