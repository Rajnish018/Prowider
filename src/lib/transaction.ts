import { sql } from 'drizzle-orm';
import { db, type DbTransaction } from '../db/index.ts';
import { SYSTEM_LOCK_ID } from '../db/seed-data.ts';
import { AppError } from './errors.ts';

/**
 * Serializes all shared allocation, quota, provider activity, and payment
 * mutations using PostgreSQL row-level locking on the singleton system_locks row.
 * No external HTTP/email calls or sleeps may happen inside fn.
 */
export async function withBusinessTransaction<T>(
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  return db.transaction(
    async (tx) => {
      const result = await tx.execute<{ id: number }>(
        sql`SELECT id FROM "system_locks" WHERE id = ${SYSTEM_LOCK_ID} FOR UPDATE`,
      );
      if (result.rows.length !== 1) {
        throw new AppError(
          500,
          'LOCK_NOT_SEEDED',
          'Database lock row is missing. Run database seeding first.',
        );
      }
      return fn(tx);
    },
    {
      isolationLevel: 'read committed',
      accessMode: 'read write',
    },
  );
}

/**
 * Consistent read-only snapshot for dashboard polling without acquiring write locks.
 */
export async function withConsistentRead<T>(
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  return db.transaction(
    async (tx) => fn(tx),
    {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    },
  );
}
