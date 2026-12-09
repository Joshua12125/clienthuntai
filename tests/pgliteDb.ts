import { PGlite } from '@electric-sql/pglite';
import { applyScope, type Db, type Query, type Scope } from '../src/db/db.js';
import { migrate } from '../src/db/migrate.js';

/**
 * TEST ONLY: real Postgres (compiled to WebAssembly) behind the same Db interface,
 * so migrations, Row Level Security and SQL are exercised exactly as on Supabase.
 * PGlite has one connection, so transactions are serialised here.
 */
export class PgliteDb implements Db {
  private chain: Promise<unknown> = Promise.resolve();
  private constructor(readonly pg: PGlite) {}

  static async create(): Promise<PgliteDb> {
    const db = new PgliteDb(new PGlite());
    await migrate((sql, params) => db.raw(sql, params));
    return db;
  }

  /** Owner-level statement (migrations, test setup). */
  async raw(sql: string, params?: unknown[]): Promise<any[]> {
    if (params && params.length) return (await this.pg.query(sql, params)).rows as any[];
    const results = await this.pg.exec(sql);
    return (results.at(-1)?.rows ?? []) as any[];
  }

  tx<T>(scope: Scope, fn: (q: Query) => Promise<T>): Promise<T> {
    const run = async () => {
      const q: Query = async (sql, params) => (await this.pg.query(sql, (params ?? []) as any[])).rows as any[];
      await this.pg.exec('begin');
      try {
        await applyScope(q, scope);
        const out = await fn(q);
        await this.pg.exec('commit');
        return out;
      } catch (e) {
        await this.pg.exec('rollback');
        throw e;
      }
    };
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => undefined);
    return next;
  }

  async close() {
    await this.pg.close();
  }
}
