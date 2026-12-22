import 'dotenv/config';
import { eq, sql } from 'drizzle-orm';
import { db, pool, type DbTransaction } from './index.ts';
import {
  providerServices,
  providers,
  quotaPeriods,
  rotationStates,
  services,
  subscriptions,
  systemLocks,
} from './schema.ts';
import {
  QUOTA_CAPACITY,
  QUOTA_PERIOD_MS,
  SEED_MEMBERSHIPS,
  SEED_PROVIDERS,
  SEED_SERVICES,
  SYSTEM_LOCK_ID,
} from './seed-data.ts';

/**
 * Idempotent seed helper. Never resets rotation cursors, active flags, or quota usage
 * on subsequent runs.
 */
export async function runIdempotentSeed(tx: DbTransaction): Promise<void> {
  // Ensure singleton lock row exists first, then acquire it.
  await tx.insert(systemLocks).values({ id: SYSTEM_LOCK_ID }).onConflictDoNothing();
  await tx.execute(sql`SELECT id FROM "system_locks" WHERE id = ${SYSTEM_LOCK_ID} FOR UPDATE`);

  // Upsert services (stable IDs 1..3)
  for (const svc of SEED_SERVICES) {
    await tx
      .insert(services)
      .values({ id: svc.id, name: svc.name })
      .onConflictDoUpdate({
        target: services.id,
        set: { name: svc.name },
      });
  }

  // Upsert providers (stable IDs 1..8); preserve isActive on conflict
  for (const prov of SEED_PROVIDERS) {
    await tx
      .insert(providers)
      .values({ id: prov.id, name: prov.name, email: prov.email, isActive: true })
      .onConflictDoUpdate({
        target: providers.id,
        set: { name: prov.name, email: prov.email },
      });
  }

  // Upsert all 16 memberships
  for (const m of SEED_MEMBERSHIPS) {
    await tx
      .insert(providerServices)
      .values({
        providerId: m.providerId,
        serviceId: m.serviceId,
        mandatory: m.mandatory,
        optionalOrder: m.optionalOrder,
      })
      .onConflictDoUpdate({
        target: [providerServices.providerId, providerServices.serviceId],
        set: { mandatory: m.mandatory, optionalOrder: m.optionalOrder },
      });
  }

  // Initialize rotation cursor only if missing (never reset)
  for (const svc of SEED_SERVICES) {
    await tx
      .insert(rotationStates)
      .values({ serviceId: svc.id, nextIndex: 0 })
      .onConflictDoNothing();
  }

  const now = new Date();
  const endsAt = new Date(now.getTime() + QUOTA_PERIOD_MS);

  // Initialize missing subscriptions and initial quota period only if provider has NO historical period
  for (const prov of SEED_PROVIDERS) {
    await tx
      .insert(subscriptions)
      .values({ providerId: prov.id, status: 'INACTIVE' })
      .onConflictDoNothing();

    const existingPeriods = await tx
      .select({ id: quotaPeriods.id })
      .from(quotaPeriods)
      .where(eq(quotaPeriods.providerId, prov.id))
      .limit(1);

    if (existingPeriods.length === 0) {
      await tx.insert(quotaPeriods).values({
        providerId: prov.id,
        startsAt: now,
        endsAt,
        capacity: QUOTA_CAPACITY,
        used: 0,
        source: 'INITIAL',
      });
    }
  }
}

async function main() {
  await db.transaction(async (tx) => {
    await runIdempotentSeed(tx);
  });
  console.log('Seed completed idempotently.');
}

// Execute only when run directly
const isDirectRun =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.endsWith('seed.ts');

if (isDirectRun) {
  main()
    .then(async () => {
      await pool.end();
    })
    .catch(async (err) => {
      console.error('Seed failed:', err);
      await pool.end();
      process.exit(1);
    });
}
