import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config();

const sqlHost = process.env['SQL_HOST'];
const sqlDbName = process.env['SQL_DB_NAME'];
const user = process.env['SQL_ADMIN_USER'];
const password = process.env['SQL_ADMIN_PASSWORD'];
const directUrl = process.env['DATABASE_DIRECT_URL'] ?? process.env['DATABASE_URL'] ??
  (sqlHost?.startsWith('postgresql://') || sqlHost?.startsWith('postgres://') ? sqlHost : undefined);

if (!directUrl && !sqlHost) throw new Error('DATABASE_DIRECT_URL or SQL_HOST must be set.');
if (!directUrl && !sqlDbName) throw new Error('SQL_DB_NAME must be set when no DATABASE_DIRECT_URL is supplied.');
if (!directUrl && !user) throw new Error('SQL_ADMIN_USER must be set when no DATABASE_DIRECT_URL is supplied.');
if (!directUrl && !password) throw new Error('SQL_ADMIN_PASSWORD must be set when no DATABASE_DIRECT_URL is supplied.');

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials: directUrl
    ? { url: directUrl }
    : { host: sqlHost!, user: user!, password: password!, database: sqlDbName!, ssl: false },
  verbose: true,
});
