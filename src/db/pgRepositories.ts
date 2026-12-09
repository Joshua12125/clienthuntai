import { randomUUID } from 'node:crypto';
import type { AuditEntry, AuditLog } from '../audit/auditLog.js';
import type { ProcessedEventStore } from '../billing/billingService.js';
import type { OpportunitySearch, OutreachDraft, OutreachEvent, Prospect, ProspectStatus } from '../domain/types.js';
import type { Logger } from '../lib/logger.js';
import type { OutreachRepository, ProspectRepository, SearchRepository } from '../repositories/repositories.js';
import type { UsageMeter } from '../subscriptions/plans.js';
import type { Subscription, SubscriptionRepository } from '../subscriptions/subscriptions.js';
import type { UsageRepository, UsageReservation } from '../usage/usage.js';
import type { Db } from './db.js';

/**
 * Postgres implementations of every store. Each call runs in a transaction
 * scoped to one user (or to the system for billing and maintenance), so Row
 * Level Security in supabase/migrations backs up the WHERE clauses below.
 */

const user = (userId: string) => ({ userId });
const iso = (v: unknown) => (v instanceof Date ? v : new Date(String(v)));
const asJson = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

export class PgProspectRepository implements ProspectRepository {
  constructor(private readonly db: Db) {}

  private row(p: Prospect) {
    return [p.id, p.userId, p.domainKey ?? null, p.businessName.trim().toLowerCase() + '|' + (p.location ?? '').trim().toLowerCase(), p.status, p.score?.value ?? null, p.tags, JSON.stringify(p), p.createdAt, p.updatedAt];
  }

  async create(p: Prospect) {
    await this.db.tx(user(p.userId), (q) =>
      q(
        `insert into clienthunt.prospects (id, user_id, domain_key, name_key, status, score, tags, data, created_at, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)`,
        this.row(p),
      ),
    );
    return structuredClone(p);
  }

  async update(p: Prospect) {
    const [id, userId, domainKey, nameKey, status, score, tags, data, , updatedAt] = this.row(p);
    const rows = await this.db.tx(user(p.userId), (q) =>
      q(
        `update clienthunt.prospects set domain_key=$3, name_key=$4, status=$5, score=$6, tags=$7, data=$8::jsonb, updated_at=$9
         where id=$1 and user_id=$2 returning id`,
        [id, userId, domainKey, nameKey, status, score, tags, data, updatedAt],
      ),
    );
    if (!rows.length) throw new Error('prospect not found for update');
    return structuredClone(p);
  }

  async get(userId: string, id: string) {
    const rows = await this.db.tx(user(userId), (q) => q<{ data: unknown }>('select data from clienthunt.prospects where id=$1 and user_id=$2', [id, userId]));
    return rows[0] ? asJson<Prospect>(rows[0].data) : undefined;
  }

  async findByDomainKey(userId: string, domainKey: string) {
    const rows = await this.db.tx(user(userId), (q) =>
      q<{ data: unknown }>('select data from clienthunt.prospects where user_id=$1 and domain_key=$2', [userId, domainKey]),
    );
    return rows[0] ? asJson<Prospect>(rows[0].data) : undefined;
  }

  async findByNameAndLocation(userId: string, name: string, location: string | undefined) {
    const key = name.trim().toLowerCase() + '|' + (location ?? '').trim().toLowerCase();
    const rows = await this.db.tx(user(userId), (q) =>
      q<{ data: unknown }>('select data from clienthunt.prospects where user_id=$1 and name_key=$2 limit 1', [userId, key]),
    );
    return rows[0] ? asJson<Prospect>(rows[0].data) : undefined;
  }

  async count(userId: string) {
    const rows = await this.db.tx(user(userId), (q) => q<{ n: string | number }>('select count(*) as n from clienthunt.prospects where user_id=$1', [userId]));
    return Number(rows[0]?.n ?? 0);
  }

  async delete(userId: string, id: string) {
    const rows = await this.db.tx(user(userId), (q) => q('delete from clienthunt.prospects where id=$1 and user_id=$2 returning id', [id, userId]));
    return rows.length > 0;
  }

  async list(
    userId: string,
    filter: { status?: ProspectStatus; tag?: string; minScore?: number; ids?: string[] },
    page: { limit: number; offset: number },
  ) {
    const where = ['user_id = $1'];
    const params: unknown[] = [userId];
    if (filter.status) {
      params.push(filter.status);
      where.push(`status = $${params.length}`);
    }
    if (filter.tag) {
      params.push(filter.tag);
      where.push(`$${params.length} = any(tags)`);
    }
    if (filter.minScore !== undefined) {
      params.push(filter.minScore);
      where.push(`coalesce(score, -1) >= $${params.length}`);
    }
    if (filter.ids) {
      params.push(filter.ids);
      where.push(`id = any($${params.length}::uuid[])`);
    }
    const sqlWhere = where.join(' and ');
    return this.db.tx(user(userId), async (q) => {
      const total = Number((await q<{ n: string | number }>(`select count(*) as n from clienthunt.prospects where ${sqlWhere}`, params))[0]?.n ?? 0);
      const rows = await q<{ data: unknown }>(
        `select data from clienthunt.prospects where ${sqlWhere} order by updated_at desc limit $${params.length + 1} offset $${params.length + 2}`,
        [...params, page.limit, page.offset],
      );
      return { items: rows.map((r) => asJson<Prospect>(r.data)), total };
    });
  }
}

export class PgSearchRepository implements SearchRepository {
  constructor(private readonly db: Db) {}
  async create(s: OpportunitySearch) {
    await this.db.tx(user(s.userId), (q) =>
      q('insert into clienthunt.searches (id, user_id, data, created_at, updated_at) values ($1,$2,$3::jsonb,$4,$5)', [s.id, s.userId, JSON.stringify(s), s.createdAt, s.updatedAt]),
    );
    return structuredClone(s);
  }
  async update(s: OpportunitySearch) {
    await this.db.tx(user(s.userId), (q) =>
      q('update clienthunt.searches set data=$3::jsonb, updated_at=$4 where id=$1 and user_id=$2', [s.id, s.userId, JSON.stringify(s), s.updatedAt]),
    );
    return structuredClone(s);
  }
  async get(userId: string, id: string) {
    const rows = await this.db.tx(user(userId), (q) => q<{ data: unknown }>('select data from clienthunt.searches where id=$1 and user_id=$2', [id, userId]));
    return rows[0] ? asJson<OpportunitySearch>(rows[0].data) : undefined;
  }
}

export class PgOutreachRepository implements OutreachRepository {
  constructor(private readonly db: Db) {}
  async createDraft(d: OutreachDraft) {
    await this.db.tx(user(d.userId), (q) =>
      q('insert into clienthunt.outreach_drafts (id, user_id, prospect_id, data, created_at) values ($1,$2,$3,$4::jsonb,$5)', [d.id, d.userId, d.prospectId, JSON.stringify(d), d.createdAt]),
    );
    return structuredClone(d);
  }
  async getDraft(userId: string, id: string) {
    const rows = await this.db.tx(user(userId), (q) => q<{ data: unknown }>('select data from clienthunt.outreach_drafts where id=$1 and user_id=$2', [id, userId]));
    return rows[0] ? asJson<OutreachDraft>(rows[0].data) : undefined;
  }
  async createEvent(e: OutreachEvent) {
    await this.db.tx(user(e.userId), (q) =>
      q('insert into clienthunt.outreach_events (id, user_id, prospect_id, data, created_at) values ($1,$2,$3,$4::jsonb,$5)', [e.id, e.userId, e.prospectId, JSON.stringify(e), e.createdAt]),
    );
    return structuredClone(e);
  }
  async listEvents(userId: string, prospectId: string) {
    const rows = await this.db.tx(user(userId), (q) =>
      q<{ data: unknown }>('select data from clienthunt.outreach_events where user_id=$1 and prospect_id=$2 order by created_at', [userId, prospectId]),
    );
    return rows.map((r) => asJson<OutreachEvent>(r.data));
  }
  async deleteForProspect(userId: string, prospectId: string) {
    return this.db.tx(user(userId), async (q) => {
      const drafts = await q('delete from clienthunt.outreach_drafts where user_id=$1 and prospect_id=$2 returning id', [userId, prospectId]);
      const events = await q('delete from clienthunt.outreach_events where user_id=$1 and prospect_id=$2 returning id', [userId, prospectId]);
      return { drafts: drafts.length, events: events.length };
    });
  }
}

type SubRow = {
  user_id: string;
  plan_id: Subscription['planId'];
  status: Subscription['status'];
  billing_interval: Subscription['interval'];
  current_period_start: Date | string;
  current_period_end: Date | string;
  cancel_at_period_end: boolean;
  canceled_at: Date | string | null;
  pending_plan_id: Subscription['planId'] | null;
  pending_interval: Subscription['interval'] | null;
  billing_provider: 'bachs' | null;
  billing_customer_id: string | null;
  billing_subscription_id: string | null;
  billing_product_id: string | null;
  last_billing_event_at: Date | string | null;
  updated_at: Date | string;
};

function toSub(r: SubRow): Subscription {
  return {
    userId: r.user_id,
    planId: r.plan_id,
    status: r.status,
    interval: r.billing_interval,
    currentPeriodStart: iso(r.current_period_start),
    currentPeriodEnd: iso(r.current_period_end),
    cancelAtPeriodEnd: r.cancel_at_period_end,
    updatedAt: iso(r.updated_at),
    ...(r.canceled_at ? { canceledAt: iso(r.canceled_at) } : {}),
    ...(r.pending_plan_id ? { pendingPlanId: r.pending_plan_id } : {}),
    ...(r.pending_interval ? { pendingInterval: r.pending_interval } : {}),
    ...(r.billing_provider ? { billingProvider: r.billing_provider } : {}),
    ...(r.billing_customer_id ? { billingCustomerId: r.billing_customer_id } : {}),
    ...(r.billing_subscription_id ? { billingSubscriptionId: r.billing_subscription_id } : {}),
    ...(r.billing_product_id ? { billingProductId: r.billing_product_id } : {}),
    ...(r.last_billing_event_at ? { lastBillingEventAt: iso(r.last_billing_event_at) } : {}),
  };
}

export class PgSubscriptionRepository implements SubscriptionRepository {
  constructor(private readonly db: Db) {}
  async get(userId: string) {
    const rows = await this.db.tx(user(userId), (q) => q<SubRow>('select * from clienthunt.subscriptions where user_id=$1', [userId]));
    return rows[0] ? toSub(rows[0]) : undefined;
  }
  /** Cross-user lookup for billing webhooks: system scope. */
  async findByBillingSubscriptionId(id: string) {
    const rows = await this.db.tx('system', (q) => q<SubRow>('select * from clienthunt.subscriptions where billing_subscription_id=$1', [id]));
    return rows[0] ? toSub(rows[0]) : undefined;
  }
  async upsert(s: Subscription) {
    await this.db.tx(user(s.userId), (q) =>
      q(
        `insert into clienthunt.subscriptions (user_id, plan_id, status, billing_interval, current_period_start, current_period_end, cancel_at_period_end,
           canceled_at, pending_plan_id, pending_interval, billing_provider, billing_customer_id, billing_subscription_id, billing_product_id, last_billing_event_at, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         on conflict (user_id) do update set plan_id=excluded.plan_id, status=excluded.status, billing_interval=excluded.billing_interval,
           current_period_start=excluded.current_period_start, current_period_end=excluded.current_period_end, cancel_at_period_end=excluded.cancel_at_period_end,
           canceled_at=excluded.canceled_at, pending_plan_id=excluded.pending_plan_id, pending_interval=excluded.pending_interval, billing_provider=excluded.billing_provider,
           billing_customer_id=excluded.billing_customer_id, billing_subscription_id=excluded.billing_subscription_id, billing_product_id=excluded.billing_product_id,
           last_billing_event_at=excluded.last_billing_event_at, updated_at=excluded.updated_at`,
        [
          s.userId, s.planId, s.status, s.interval, s.currentPeriodStart, s.currentPeriodEnd, s.cancelAtPeriodEnd, s.canceledAt ?? null,
          s.pendingPlanId ?? null, s.pendingInterval ?? null, s.billingProvider ?? null, s.billingCustomerId ?? null,
          s.billingSubscriptionId ?? null, s.billingProductId ?? null, s.lastBillingEventAt ?? null, s.updatedAt,
        ],
      ),
    );
  }
}

/** Reservations older than this are treated as abandoned (e.g. a crashed request). */
const STALE_RESERVATION = '10 minutes';

export class PgUsageRepository implements UsageRepository {
  constructor(private readonly db: Db) {}

  async reserve(input: Omit<UsageReservation, 'id'> & { limit: number }): Promise<UsageReservation | null> {
    return this.db.tx(user(input.userId), async (q) => {
      // The counter row lock serialises concurrent reservations for this user and meter.
      await q('insert into clienthunt.usage_counters (user_id, meter, period_key, used) values ($1,$2,$3,0) on conflict do nothing', [input.userId, input.meter, input.periodKey]);
      const used = Number((await q<{ used: number }>('select used from clienthunt.usage_counters where user_id=$1 and meter=$2 and period_key=$3 for update', [input.userId, input.meter, input.periodKey]))[0]?.used ?? 0);
      await q(`delete from clienthunt.usage_reservations where user_id=$1 and created_at < now() - interval '${STALE_RESERVATION}'`, [input.userId]);
      const held = Number((await q<{ held: string | number }>('select coalesce(sum(units),0) as held from clienthunt.usage_reservations where user_id=$1 and meter=$2 and period_key=$3', [input.userId, input.meter, input.periodKey]))[0]?.held ?? 0);
      if (used + held + input.units > input.limit) return null;
      const id = randomUUID();
      await q('insert into clienthunt.usage_reservations (id, user_id, meter, period_key, units) values ($1,$2,$3,$4,$5)', [id, input.userId, input.meter, input.periodKey, input.units]);
      return { id, userId: input.userId, meter: input.meter, periodKey: input.periodKey, units: input.units };
    });
  }

  async commit(r: UsageReservation, toolName: string) {
    await this.db.tx(user(r.userId), async (q) => {
      const gone = await q<{ units: number }>('delete from clienthunt.usage_reservations where id=$1 and user_id=$2 returning units', [r.id, r.userId]);
      if (!gone.length) return;
      await q('update clienthunt.usage_counters set used = used + $4 where user_id=$1 and meter=$2 and period_key=$3', [r.userId, r.meter, r.periodKey, r.units]);
      await q('insert into clienthunt.usage_events (user_id, meter, period_key, units, tool_name) values ($1,$2,$3,$4,$5)', [r.userId, r.meter, r.periodKey, r.units, toolName]);
    });
  }

  async release(r: UsageReservation) {
    await this.db.tx(user(r.userId), (q) => q('delete from clienthunt.usage_reservations where id=$1 and user_id=$2', [r.id, r.userId]));
  }

  async getUsed(userId: string, meter: UsageMeter, periodKey: string) {
    const rows = await this.db.tx(user(userId), (q) => q<{ used: number }>('select used from clienthunt.usage_counters where user_id=$1 and meter=$2 and period_key=$3', [userId, meter, periodKey]));
    return Number(rows[0]?.used ?? 0);
  }

  async refund(input: Omit<UsageReservation, 'id'> & { reason: string }) {
    await this.db.tx(user(input.userId), async (q) => {
      await q('update clienthunt.usage_counters set used = greatest(0, used - $4) where user_id=$1 and meter=$2 and period_key=$3', [input.userId, input.meter, input.periodKey, input.units]);
      await q('insert into clienthunt.usage_events (user_id, meter, period_key, units, tool_name) values ($1,$2,$3,$4,$5)', [input.userId, input.meter, input.periodKey, -input.units, `refund:${input.reason}`]);
    });
  }
}

export class PgAuditLog implements AuditLog {
  constructor(
    private readonly db: Db,
    private readonly logger?: Logger,
  ) {}
  async record(entry: Omit<AuditEntry, 'id' | 'at'>) {
    const full = { ...entry, id: randomUUID(), at: new Date() };
    this.logger?.info({ audit: full }, 'audit');
    try {
      await this.db.tx(entry.userId ? user(entry.userId) : 'system', (q) =>
        q('insert into clienthunt.audit_log (id, at, user_id, action, outcome, error_code, meta) values ($1,$2,$3,$4,$5,$6,$7::jsonb)', [
          full.id, full.at, entry.userId, entry.action, entry.outcome, entry.errorCode ?? null, entry.meta ? JSON.stringify(entry.meta) : null,
        ]),
      );
    } catch (err) {
      // Auditing must never break the user's request; the log line above still exists.
      this.logger?.error({ err }, 'audit write failed');
    }
  }
}

export class PgProcessedEventStore implements ProcessedEventStore {
  constructor(private readonly db: Db) {}
  async has(id: string) {
    return (await this.db.tx('system', (q) => q('select 1 from clienthunt.processed_billing_events where id=$1', [id]))).length > 0;
  }
  async add(id: string) {
    await this.db.tx('system', (q) => q('insert into clienthunt.processed_billing_events (id) values ($1) on conflict do nothing', [id]));
  }
}

/**
 * Retention promised in the privacy policy: saved searches 90 days, audit log
 * 12 months, processed webhook IDs 90 days, abandoned usage reservations.
 */
export async function pruneExpired(db: Db) {
  return db.tx('system', async (q) => {
    const searches = await q(`delete from clienthunt.searches where created_at < now() - interval '90 days' returning id`);
    const audit = await q(`delete from clienthunt.audit_log where at < now() - interval '365 days' returning id`);
    await q(`delete from clienthunt.processed_billing_events where processed_at < now() - interval '90 days'`);
    await q(`delete from clienthunt.usage_reservations where created_at < now() - interval '${STALE_RESERVATION}'`);
    return { searches: searches.length, audit: audit.length };
  });
}
