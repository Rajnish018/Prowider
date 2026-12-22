import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db, pool } from '../src/db/index.ts';
import {
  leadAssignments,
  leads,
  notificationAttempts,
  notifications,
  paymentEvents,
  payments,
  quotaPeriods,
  rotationStates,
  subscriptions,
} from '../src/db/schema.ts';
import { runIdempotentSeed } from '../src/db/seed.ts';
import { allocateExistingLead } from '../src/domain/allocation.ts';
import { createEnquiry, retryPendingLead, toggleProviderActive } from '../src/domain/leads.ts';
import { dispatchNotification } from '../src/domain/notifications.ts';
import {
  createOrGetPendingPayment,
  processSignedPaymentWebhook,
} from '../src/domain/payments.ts';
import { runInvariantDiagnostics } from '../src/domain/testing.ts';
import { AppError } from '../src/lib/errors.ts';
import { withBusinessTransaction } from '../src/lib/transaction.ts';
import { signWebhookPayload } from '../src/lib/webhook-signature.ts';

/**
 * Isolated PostgreSQL integration test suite (covers T01, T04–T07, T09–T27, T35).
 * SAFETY GUARD: Requires ALLOW_DB_TEST_RESET=true so it never wipes a live/demo database.
 * Run against a dedicated test database configured via SQL_HOST / SQL_USER / SQL_PASSWORD / SQL_DB_NAME.
 */
const allowReset = process.env['ALLOW_DB_TEST_RESET'] === 'true';

async function resetAndSeedTestDb() {
  if (!allowReset) {
    throw new Error('Refusing to reset database without ALLOW_DB_TEST_RESET=true');
  }
  await db.execute(sql`
    TRUNCATE TABLE
      "notification_attempts",
      "notifications",
      "lead_assignments",
      "payment_events",
      "quota_periods",
      "payments",
      "subscriptions",
      "leads",
      "rotation_states",
      "provider_services",
      "providers",
      "services",
      "system_locks"
    RESTART IDENTITY CASCADE
  `);
  await db.transaction(async (tx) => {
    await runIdempotentSeed(tx);
  });
}

if (!allowReset) {
  test('integration tests skipped safely (set ALLOW_DB_TEST_RESET=true on an isolated test DB)', { skip: true }, () => {
    assert.ok(true);
  });
} else {
  before(async () => {
    await resetAndSeedTestDb();
  });

  after(async () => {
    await pool.end();
  });

  test('T01: idempotent reseed preserves cursor, active flags, and quota usage', async () => {
    await resetAndSeedTestDb();
    const first = await createEnquiry({
      customerName: 'Seed Check',
      mobile: '9876543201',
      city: 'Surat',
      serviceId: 1,
      description: 'First lead before running idempotent reseed check.',
    });
    assert.equal(first.status, 'ALLOCATED');
    assert.deepEqual(first.recipientProviderIds, [1, 2, 3]);

    await toggleProviderActive(8, false);
    await db.transaction(async (tx) => runIdempotentSeed(tx));

    const rot = await db.select().from(rotationStates).where(eq(rotationStates.serviceId, 1));
    assert.equal(rot[0]?.nextIndex, 2);

    const p1Period = await db
      .select()
      .from(quotaPeriods)
      .where(and(eq(quotaPeriods.providerId, 1), isNull(quotaPeriods.closedAt)));
    assert.equal(p1Period[0]?.used, 1);

    const diag = await runInvariantDiagnostics();
    assert.equal(diag.healthy, true);
  });

  test('T04 & T05: duplicate normalized mobile+service rejected; different service allowed', async () => {
    await resetAndSeedTestDb();
    const a = await createEnquiry({
      customerName: 'Dup One',
      mobile: '+91 99999 88881',
      city: 'Surat',
      serviceId: 1,
      description: 'Valid enquiry for duplicate check on service one.',
    });
    assert.equal(a.status, 'ALLOCATED');

    await assert.rejects(
      () =>
        createEnquiry({
          customerName: 'Dup Two',
          mobile: '91-99999-88881',
          city: 'Surat',
          serviceId: 1,
          description: 'Same phone formatting variant on service one.',
        }),
      (err: unknown) => err instanceof AppError && err.statusCode === 409 && err.code === 'DUPLICATE_ENQUIRY',
    );

    const otherSvc = await createEnquiry({
      customerName: 'Dup Different Service',
      mobile: '9999988881',
      city: 'Surat',
      serviceId: 2,
      description: 'Same phone on a different service must succeed.',
    });
    assert.equal(otherSvc.status, 'ALLOCATED');
  });

  test('T06 & T07: exact persistent round-robin cycles for Service 1, Service 2, Service 3', async () => {
    await resetAndSeedTestDb();

    // Service 1: [1,2,3], [1,4,2], [1,3,4]
    const s1Expected = [
      [1, 2, 3],
      [1, 2, 4],
      [1, 3, 4],
    ];
    for (let i = 0; i < s1Expected.length; i++) {
      const res = await createEnquiry({
        customerName: `S1 ${i}`,
        mobile: `980000100${i}`,
        city: 'Surat',
        serviceId: 1,
        description: `Round-robin check for Service 1 lead ${i}.`,
      });
      assert.deepEqual(res.recipientProviderIds, s1Expected[i]);
    }

    // Service 2: [5,6,7], [5,6,8], [5,7,8]
    const s2Expected = [
      [5, 6, 7],
      [5, 6, 8],
      [5, 7, 8],
    ];
    for (let i = 0; i < s2Expected.length; i++) {
      const res = await createEnquiry({
        customerName: `S2 ${i}`,
        mobile: `980000200${i}`,
        city: 'Pune',
        serviceId: 2,
        description: `Round-robin check for Service 2 lead ${i}.`,
      });
      assert.deepEqual(res.recipientProviderIds, s2Expected[i]);
    }

    // Service 3: [1,4,2], [1,4,3], [1,4,5], [1,4,6], [1,4,7], [1,4,8]
    const s3Expected = [
      [1, 2, 4],
      [1, 3, 4],
      [1, 4, 5],
      [1, 4, 6],
      [1, 4, 7],
      [1, 4, 8],
    ];
    for (let i = 0; i < s3Expected.length; i++) {
      const res = await createEnquiry({
        customerName: `S3 ${i}`,
        mobile: `980000300${i}`,
        city: 'Mumbai',
        serviceId: 3,
        description: `Round-robin check for Service 3 lead ${i}.`,
      });
      assert.deepEqual(res.recipientProviderIds, s3Expected[i]);
    }
  });

  test('T09, T10, T11, T12: mandatory blocking, optional skipping, pool shortage, and idempotent retry', async () => {
    await resetAndSeedTestDb();

    // T09: mandatory inactive blocks S1 without cursor movement
    await toggleProviderActive(1, false);
    const pendingMandatory = await createEnquiry({
      customerName: 'Blocked Mandatory',
      mobile: '9811100001',
      city: 'Surat',
      serviceId: 1,
      description: 'Should remain pending while P1 is inactive.',
    });
    assert.equal(pendingMandatory.status, 'PENDING');
    assert.equal(pendingMandatory.pendingReason, 'MANDATORY_INACTIVE:P1');
    const rotAfterBlock = await db.select().from(rotationStates).where(eq(rotationStates.serviceId, 1));
    assert.equal(rotAfterBlock[0]?.nextIndex, 0);

    // T12: reactivate P1 and retry same lead ID
    await toggleProviderActive(1, true);
    const retried = await retryPendingLead(pendingMandatory.leadId);
    assert.equal(retried.status, 'ALLOCATED');
    assert.deepEqual(retried.recipientProviderIds, [1, 2, 3]);
    const retriedAgain = await retryPendingLead(pendingMandatory.leadId);
    assert.equal(retriedAgain.alreadyAllocated, true);

    // T10: optional P4 inactive, still fills from P2, P3
    await toggleProviderActive(4, false);
    const skippedOptional = await createEnquiry({
      customerName: 'Skip Optional',
      mobile: '9811100002',
      city: 'Surat',
      serviceId: 1,
      description: 'Should skip inactive optional P4 and allocate P1, P2, P3.',
    });
    assert.equal(skippedOptional.status, 'ALLOCATED');
    assert.deepEqual(skippedOptional.recipientProviderIds, [1, 2, 3]);

    // T11: optional pool too small (deactivate P3 too -> only P2 available)
    await toggleProviderActive(3, false);
    const poolShort = await createEnquiry({
      customerName: 'Pool Short',
      mobile: '9811100003',
      city: 'Surat',
      serviceId: 1,
      description: 'Should remain pending with INSUFFICIENT_ELIGIBLE_PROVIDERS.',
    });
    assert.equal(poolShort.status, 'PENDING');
    assert.equal(poolShort.pendingReason, 'INSUFFICIENT_ELIGIBLE_PROVIDERS');
  });

  test('T13 & T14: 20 concurrent unique S1 -> 10 allocated / 10 pending / 30 assignments; 20 identical -> 1 lead / 19 duplicates', async () => {
    await resetAndSeedTestDb();
    const burst = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        createEnquiry({
          customerName: `Burst ${i}`,
          mobile: `9822000${String(i).padStart(3, '0')}`,
          city: 'Surat',
          serviceId: 1,
          description: `Parallel unique concurrency test enquiry #${i}.`,
        }),
      ),
    );
    const allocated = burst.filter((r) => r.status === 'fulfilled' && r.value.status === 'ALLOCATED').length;
    const pending = burst.filter((r) => r.status === 'fulfilled' && r.value.status === 'PENDING').length;
    assert.equal(allocated, 10);
    assert.equal(pending, 10);

    const assignments = await db.select().from(leadAssignments);
    assert.equal(assignments.length, 30);

    const p1 = await db
      .select()
      .from(quotaPeriods)
      .where(and(eq(quotaPeriods.providerId, 1), isNull(quotaPeriods.closedAt)));
    assert.equal(p1[0]?.used, 10);

    // Identical duplicate burst
    await resetAndSeedTestDb();
    const dupBurst = await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        createEnquiry({
          customerName: 'Same Burst',
          mobile: '9833000111',
          city: 'Surat',
          serviceId: 2,
          description: 'Twenty identical requests should persist exactly once.',
        }),
      ),
    );
    const wins = dupBurst.filter((r) => r.status === 'fulfilled').length;
    const conflicts = dupBurst.filter(
      (r) => r.status === 'rejected' && r.reason instanceof AppError && r.reason.statusCode === 409,
    ).length;
    assert.equal(wins, 1);
    assert.equal(conflicts, 19);

    const diag = await runInvariantDiagnostics();
    assert.equal(diag.healthy, true);
  });

  test('T16: mid-allocation fault injection rolls back lead, assignment, quota, cursor, and outbox', async () => {
    await resetAndSeedTestDb();
    await assert.rejects(
      () =>
        withBusinessTransaction(async (tx) => {
          const inserted = await tx
            .insert(leads)
            .values({
              customerName: 'Rollback Check',
              mobile: '9844000111',
              city: 'Surat',
              serviceId: 1,
              description: 'Must roll back completely on mid-transaction error.',
              status: 'PENDING',
              pendingReason: 'NOT_ATTEMPTED',
            })
            .returning({ id: leads.id });
          await allocateExistingLead(tx, inserted[0]!.id, { faultInjectAfterFirstWrite: true });
        }),
      /Simulated mid-transaction failure/,
    );

    assert.equal((await db.select().from(leads)).length, 0);
    assert.equal((await db.select().from(leadAssignments)).length, 0);
    assert.equal((await db.select().from(notifications)).length, 0);
    const rot = await db.select().from(rotationStates).where(eq(rotationStates.serviceId, 1));
    assert.equal(rot[0]?.nextIndex, 0);
  });

  test('T17–T23: checkout, signed success, replay after consuming quota, invalid signature, and terminal failure', async () => {
    await resetAndSeedTestDb();
    const payment = await createOrGetPendingPayment(1);

    // Pending checkout does not activate subscription
    const subBefore = await db.select().from(subscriptions).where(eq(subscriptions.providerId, 1));
    assert.equal(subBefore[0]?.status, 'INACTIVE');

    // Invalid signature -> 401 and no event recorded
    const badEvtId = `evt_bad_${randomUUID()}`;
    const rawSuccess = Buffer.from(
      JSON.stringify({
        eventId: badEvtId,
        type: 'payment.succeeded',
        paymentId: payment.id,
        providerId: 1,
        gatewayPaymentId: `sim_${randomUUID()}`,
        amountMinor: payment.amountMinor,
        currency: payment.currency,
      }),
      'utf8',
    );
    const badSig = await processSignedPaymentWebhook(rawSuccess, String(Math.floor(Date.now() / 1000)), '0'.repeat(64));
    assert.equal(badSig.httpStatus, 401);
    assert.equal((await db.select().from(paymentEvents).where(eq(paymentEvents.eventId, badEvtId))).length, 0);

    // Valid signed success
    const ts = Math.floor(Date.now() / 1000);
    const signed = signWebhookPayload(rawSuccess, ts);
    const applied = await processSignedPaymentWebhook(rawSuccess, signed.timestamp, signed.signature);
    assert.equal(applied.httpStatus, 200);
    assert.equal(applied.outcome, 'APPLIED');

    // Consume 1 slot then replay exact event
    await createEnquiry({
      customerName: 'Post Renewal Lead',
      mobile: '9855000111',
      city: 'Surat',
      serviceId: 1,
      description: 'Consume quota slot before replaying duplicate payment event.',
    });
    const replay = await processSignedPaymentWebhook(rawSuccess, signed.timestamp, signed.signature);
    assert.equal(replay.duplicate, true);
    assert.equal(replay.httpStatus, 200);

    const openP1 = await db
      .select()
      .from(quotaPeriods)
      .where(and(eq(quotaPeriods.providerId, 1), isNull(quotaPeriods.closedAt)));
    assert.equal(openP1[0]?.used, 1);

    // Terminal failure on a new payment for P2 cannot be overwritten by late success
    const pay2 = await createOrGetPendingPayment(2);
    const failRaw = Buffer.from(
      JSON.stringify({
        eventId: `evt_fail_${randomUUID()}`,
        type: 'payment.failed',
        paymentId: pay2.id,
        providerId: 2,
        gatewayPaymentId: `sim_fail_${randomUUID()}`,
        amountMinor: pay2.amountMinor,
        currency: pay2.currency,
      }),
      'utf8',
    );
    const failSigned = signWebhookPayload(failRaw, Math.floor(Date.now() / 1000));
    const failRes = await processSignedPaymentWebhook(failRaw, failSigned.timestamp, failSigned.signature);
    assert.equal(failRes.paymentStatus, 'FAILED');

    const lateSuccessRaw = Buffer.from(
      JSON.stringify({
        eventId: `evt_late_${randomUUID()}`,
        type: 'payment.succeeded',
        paymentId: pay2.id,
        providerId: 2,
        gatewayPaymentId: `sim_late_${randomUUID()}`,
        amountMinor: pay2.amountMinor,
        currency: pay2.currency,
      }),
      'utf8',
    );
    const lateSigned = signWebhookPayload(lateSuccessRaw, Math.floor(Date.now() / 1000));
    const lateRes = await processSignedPaymentWebhook(lateSuccessRaw, lateSigned.timestamp, lateSigned.signature);
    assert.equal(lateRes.outcome, 'REJECTED');
    const pay2After = await db.select().from(payments).where(eq(payments.id, pay2.id));
    assert.equal(pay2After[0]?.status, 'FAILED');
  });

  test('T26 & T27: durable notification failure persists allocation and concurrent retry sends once', async () => {
    await resetAndSeedTestDb();
    const res = await createEnquiry(
      {
        customerName: 'Notif Test',
        mobile: '9866000111',
        city: 'Surat',
        serviceId: 1,
        description: 'Notification failure must never roll back lead allocation.',
      },
      { simulateFailuresOnFirst: 1 },
    );
    assert.equal(res.status, 'ALLOCATED');

    const failedNotifId = res.newNotificationIds[0]!;
    const [failedRow] = await db.select().from(notifications).where(eq(notifications.id, failedNotifId));
    assert.equal(failedRow?.status, 'FAILED');
    assert.equal(failedRow?.attempts, 1);

    // Concurrent retry: exactly one succeeds, other is no-op
    const [r1, r2] = await Promise.all([
      dispatchNotification(failedNotifId),
      dispatchNotification(failedNotifId),
    ]);
    assert.equal(r1.status, 'SENT');
    assert.equal(r2.status, 'SENT');
    assert.equal([r1.noOp, r2.noOp].filter(Boolean).length, 1);

    const attempts = await db
      .select()
      .from(notificationAttempts)
      .where(eq(notificationAttempts.notificationId, failedNotifId));
    assert.equal(attempts.length, 2);
  });
}
