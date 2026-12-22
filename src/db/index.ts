import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export const createPool = (): Pool => {
  if (!global._postgresPool) {
    const configuredHost = process.env['SQL_HOST'];
    const connectionString = process.env['DATABASE_URL'] ??
      (configuredHost?.startsWith('postgresql://') || configuredHost?.startsWith('postgres://')
        ? configuredHost
        : undefined);
    global._postgresPool = new Pool({
      ...(connectionString
        ? { connectionString }
        : {
            host: configuredHost,
            user: process.env['SQL_USER'],
            password: process.env['SQL_PASSWORD'],
            database: process.env['SQL_DB_NAME'],
          }),
      max: 10,
      connectionTimeoutMillis: 15000,
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

export const pool = createPool();
export const db = drizzle(pool, { schema });
export type Database = typeof db;
export type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
