import pg from 'pg';

/**
 * Database access with Row Level Security on every query.
 *
 * Each unit of work runs in one transaction that first switches to the
 * `clienthunt_app` role (which RLS applies to) and records who it is acting for:
 *  - { userId }  → only that user's rows are visible or writable;
 *  - 'system'    → billing webhooks and maintenance, which work across users.
 * So even a bug in a repository cannot read another user's data: Postgres refuses.
 */
export type Scope = { userId: string } | 'system';
export type Query = <R = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<R[]>;

export interface Db {
  tx<T>(scope: Scope, fn: (q: Query) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export const APP_ROLE = 'clienthunt_app';

export async function applyScope(q: Query, scope: Scope, role = APP_ROLE) {
  await q(`set local role ${role}`);
  if (scope === 'system') await q(`select set_config('app.system', 'on', true)`);
  else await q(`select set_config('app.user_id', $1, true)`, [scope.userId]);
}

/** Production implementation over a pg connection pool (Supabase session pooler). */
export class PgDb implements Db {
  readonly pool: pg.Pool;

  constructor(opts: { connectionString: string; ssl: boolean; max?: number; role?: string }) {
    this.pool = new pg.Pool({
      connectionString: opts.connectionString,
      max: opts.max ?? 10,
      ...(opts.ssl ? { ssl: { rejectUnauthorized: false } } : {}),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
    this.role = opts.role ?? APP_ROLE;
  }

  private readonly role: string;

  async tx<T>(scope: Scope, fn: (q: Query) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const q: Query = async (sql, params) => (await client.query(sql, params as unknown[])).rows;
    try {
      await client.query('begin');
      await applyScope(q, scope, this.role);
      const out = await fn(q);
      await client.query('commit');
      return out;
    } catch (e) {
      await client.query('rollback').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  /** Runs statements as the connecting (owner) role, for migrations only. */
  async asOwner<T>(fn: (q: Query) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      return await fn(async (sql, params) => (await client.query(sql, params as unknown[])).rows);
    } finally {
      client.release();
    }
  }

  close() {
    return this.pool.end();
  }
}
