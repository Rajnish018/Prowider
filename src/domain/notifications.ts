import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  leadAssignments,
  leads,
  notificationAttempts,
  notifications,
  providers,
  services,
} from '../db/schema.ts';
import { AppError } from '../lib/errors.ts';
import type { NotificationRow, PaginatedResult } from '../types/api.ts';

export interface NotificationDispatchResult {
  notificationId: string;
  status: 'PENDING' | 'FAILED' | 'SENT';
  attempts: number;
  lastError: string | null;
  noOp: boolean;
}

/**
 * Deterministic simulated email transport running in its own short transaction
 * AFTER allocation commits. Locks the Notification row FOR UPDATE to make
 * concurrent retries strictly idempotent.
 */
export async function dispatchNotification(
  notificationId: string,
): Promise<NotificationDispatchResult> {
  return db.transaction(async (tx) => {
    const locked = await tx.execute<{
      id: string;
      status: 'PENDING' | 'FAILED' | 'SENT';
      attempts: number;
      last_error: string | null;
      simulate_failures_left: number;
    }>(
      sql`SELECT id, status, attempts, last_error, simulate_failures_left FROM "notifications" WHERE id = ${notificationId}::uuid FOR UPDATE`,
    );

    const row = locked.rows[0];
    if (!row) {
      throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'Notification record not found.');
    }

    if (row.status === 'SENT') {
      return {
        notificationId: row.id,
        status: 'SENT',
        attempts: row.attempts,
        lastError: null,
        noOp: true,
      };
    }

    const now = new Date();
    const attemptNumber = row.attempts + 1;
    const shouldFail = row.simulate_failures_left > 0;

    if (shouldFail) {
      const errorMessage = 'Simulated provider email relay timeout (retryable).';
      await tx.insert(notificationAttempts).values({
        notificationId: row.id,
        attemptNumber,
        succeeded: false,
        error: errorMessage,
        attemptedAt: now,
      });

      await tx
        .update(notifications)
        .set({
          status: 'FAILED',
          attempts: attemptNumber,
          lastError: errorMessage,
          lastAttemptAt: now,
          simulateFailuresLeft: row.simulate_failures_left - 1,
          updatedAt: now,
        })
        .where(eq(notifications.id, row.id));

      return {
        notificationId: row.id,
        status: 'FAILED',
        attempts: attemptNumber,
        lastError: errorMessage,
        noOp: false,
      };
    }

    await tx.insert(notificationAttempts).values({
      notificationId: row.id,
      attemptNumber,
      succeeded: true,
      error: null,
      attemptedAt: now,
    });

    await tx
      .update(notifications)
      .set({
        status: 'SENT',
        attempts: attemptNumber,
        lastError: null,
        lastAttemptAt: now,
        sentAt: now,
        updatedAt: now,
      })
      .where(eq(notifications.id, row.id));

    return {
      notificationId: row.id,
      status: 'SENT',
      attempts: attemptNumber,
      lastError: null,
      noOp: false,
    };
  });
}

/**
 * Post-commit best-effort dispatch. Never throws so a notification error
 * cannot turn a saved lead submission into a failed request.
 */
export async function dispatchNotificationBatch(
  notificationIds: string[],
): Promise<NotificationDispatchResult[]> {
  const results: NotificationDispatchResult[] = [];
  for (const id of notificationIds) {
    try {
      results.push(await dispatchNotification(id));
    } catch (error) {
      console.error('Post-commit notification dispatch error:', error instanceof Error ? error.message : 'Unknown error');
    }
  }
  return results;
}

export async function retryAllPendingOrFailedNotifications(
  limit = 50,
): Promise<{ attempted: number; sent: number; failed: number; results: NotificationDispatchResult[] }> {
  const rows = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(inArray(notifications.status, ['PENDING', 'FAILED']))
    .orderBy(desc(notifications.updatedAt))
    .limit(Math.min(limit, 50));

  const results: NotificationDispatchResult[] = [];
  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    const res = await dispatchNotification(row.id);
    results.push(res);
    if (res.status === 'SENT') sent += 1;
    else if (res.status === 'FAILED') failed += 1;
  }

  return { attempted: rows.length, sent, failed, results };
}

export async function listNotifications(
  status: 'ALL' | 'PENDING' | 'FAILED' | 'SENT',
  page: number,
  pageSize: number,
): Promise<PaginatedResult<NotificationRow>> {
  const whereClause = status === 'ALL' ? undefined : eq(notifications.status, status);

  const totalRes = await db
    .select({ total: count() })
    .from(notifications)
    .where(whereClause);
  const total = Number(totalRes[0]?.total ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const offset = (safePage - 1) * pageSize;

  const rows = await db
    .select({
      id: notifications.id,
      assignmentId: notifications.assignmentId,
      leadId: leads.id,
      customerName: leads.customerName,
      providerId: providers.id,
      providerName: providers.name,
      serviceName: services.name,
      status: notifications.status,
      attempts: notifications.attempts,
      lastError: notifications.lastError,
      lastAttemptAt: notifications.lastAttemptAt,
      sentAt: notifications.sentAt,
      simulateFailuresLeft: notifications.simulateFailuresLeft,
      updatedAt: notifications.updatedAt,
    })
    .from(notifications)
    .innerJoin(leadAssignments, eq(notifications.assignmentId, leadAssignments.id))
    .innerJoin(leads, eq(leadAssignments.leadId, leads.id))
    .innerJoin(providers, eq(leadAssignments.providerId, providers.id))
    .innerJoin(services, eq(leads.serviceId, services.id))
    .where(whereClause)
    .orderBy(desc(notifications.updatedAt), desc(notifications.id))
    .limit(pageSize)
    .offset(offset);

  const notifIds = rows.map((r) => r.id);
  const attemptMap = new Map<
    string,
    Array<{ attemptNumber: number; succeeded: boolean; error: string | null; attemptedAt: string }>
  >();

  if (notifIds.length > 0) {
    const attemptRows = await db
      .select({
        notificationId: notificationAttempts.notificationId,
        attemptNumber: notificationAttempts.attemptNumber,
        succeeded: notificationAttempts.succeeded,
        error: notificationAttempts.error,
        attemptedAt: notificationAttempts.attemptedAt,
      })
      .from(notificationAttempts)
      .where(inArray(notificationAttempts.notificationId, notifIds))
      .orderBy(desc(notificationAttempts.attemptNumber));

    for (const a of attemptRows) {
      const list = attemptMap.get(a.notificationId) ?? [];
      list.push({
        attemptNumber: a.attemptNumber,
        succeeded: a.succeeded,
        error: a.error,
        attemptedAt: a.attemptedAt.toISOString(),
      });
      attemptMap.set(a.notificationId, list);
    }
  }

  return {
    items: rows.map((r) => ({
      id: r.id,
      assignmentId: r.assignmentId,
      leadId: r.leadId,
      customerName: r.customerName,
      providerId: r.providerId,
      providerName: r.providerName,
      serviceName: r.serviceName,
      status: r.status,
      attempts: r.attempts,
      lastError: r.lastError,
      lastAttemptAt: r.lastAttemptAt ? r.lastAttemptAt.toISOString() : null,
      sentAt: r.sentAt ? r.sentAt.toISOString() : null,
      simulateFailuresLeft: r.simulateFailuresLeft,
      updatedAt: r.updatedAt.toISOString(),
      history: attemptMap.get(r.id) ?? [],
    })),
    total,
    page: safePage,
    pageSize,
    totalPages,
  };
}

export async function listNotificationIdsForLead(leadId: string): Promise<string[]> {
  const rows = await db
    .select({ id: notifications.id })
    .from(notifications)
    .innerJoin(leadAssignments, eq(notifications.assignmentId, leadAssignments.id))
    .where(and(eq(leadAssignments.leadId, leadId)));
  return rows.map((r) => r.id);
}
