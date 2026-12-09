import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Query } from './db.js';

/**
 * Applies supabase/migrations/*.sql in name order, once each, recording them in
 * clienthunt.schema_migrations. Run: `npm run db:migrate` (uses DATABASE_URL).
 */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../../supabase/migrations/', import.meta.url));

export async function migrate(run: (sql: string, params?: unknown[]) => Promise<unknown[]>, dir = MIGRATIONS_DIR): Promise<string[]> {
  await run('create schema if not exists clienthunt');
  await run('create table if not exists clienthunt.schema_migrations (name text primary key, applied_at timestamptz not null default now())');
  const done = new Set(((await run('select name from clienthunt.schema_migrations')) as { name: string }[]).map((r) => r.name));
  const applied: string[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(file)) continue;
    const sql = readFileSync(dir + file, 'utf8');
    await run('begin');
    try {
      await run(sql);
      await run('insert into clienthunt.schema_migrations (name) values ($1)', [file]);
      await run('commit');
      applied.push(file);
    } catch (e) {
      await run('rollback');
      throw new Error(`Migration ${file} failed: ${(e as Error).message}`);
    }
  }
  return applied;
}

export type { Query };

if (import.meta.url === `file://${process.argv[1]}`) {
  const { PgDb } = await import('./db.js');
  // Only the database settings are needed here, not the full server config.
  const url = process.env['DATABASE_URL'];
  if (!url) {
    console.error('DATABASE_URL is not set');
    process.exit(1);
  }
  const ssl = !['false', '0'].includes((process.env['DATABASE_SSL'] ?? 'true').toLowerCase());
  const db = new PgDb({ connectionString: url, ssl, max: 1 });
  try {
    const applied = await db.asOwner((q) => migrate((sql, params) => q(sql, params)));
    console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date');
  } finally {
    await db.close();
  }
}
