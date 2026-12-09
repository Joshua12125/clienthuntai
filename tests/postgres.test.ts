import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrate.js';
import { pruneExpired, PgSubscriptionRepository, PgUsageRepository } from '../src/db/pgRepositories.js';
import { EntitlementService } from '../src/subscriptions/subscriptions.js';
import { PLANS } from '../src/subscriptions/plans.js';
import { UsageService } from '../src/usage/usage.js';
import { errorOf, ok, startHarness, startSite, TOKENS, WEAK_SITE_HTML, CONTACT_PAGE_HTML, type Harness } from './helpers.js';
import { PgliteDb } from './pgliteDb.js';

let db: PgliteDb;
let h: Harness;
let site: Awaited<ReturnType<typeof startSite>>;

beforeAll(async () => {
  db = await PgliteDb.create();
  h = await startHarness({ db });
  site = await startSite({ '/': WEAK_SITE_HTML, '/contact': CONTACT_PAGE_HTML });
  await h.setPlan('pro', 'pro');
}, 60_000);
afterAll(async () => {
  await h.close();
  await site.close();
  await db.close();
});

describe('migrations', () => {
  it('are recorded and not re-applied', async () => {
    const names = (await db.raw('select name from clienthunt.schema_migrations')).map((r) => r.name);
    expect(names).toContain('0001_clienthunt.sql');
    expect(await migrate((sql, params) => db.raw(sql, params))).toEqual([]);
  });
});

describe('row level security (database-enforced isolation)', () => {
  it('a user-scoped transaction cannot see or write another user\'s rows, even without a WHERE clause', async () => {
    ok(await h.call('pro', 'save_prospect', { business_name: 'RLS Co', website: 'rls.test' }));
    ok(await h.call('other', 'save_prospect', { business_name: 'Other Co', website: 'other.test' }));
    const seen = await db.tx({ userId: TOKENS.pro.userId }, (q) => q<{ user_id: string }>('select user_id from clienthunt.prospects'));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((r) => r.user_id === TOKENS.pro.userId)).toBe(true);
    await expect(
      db.tx({ userId: TOKENS.pro.userId }, (q) =>
        q(`insert into clienthunt.prospects (id, user_id, name_key, status, data, created_at, updated_at) values (gen_random_uuid(), $1, 'x|', 'new', '{}'::jsonb, now(), now())`, [TOKENS.other.userId]),
      ),
    ).rejects.toThrow(/row-level security/);
    const wiped = await db.tx({ userId: TOKENS.pro.userId }, (q) => q('delete from clienthunt.prospects where user_id = $1 returning id', [TOKENS.other.userId]));
    expect(wiped).toHaveLength(0);
  });

  it('the audit log and billing event ledger are not readable from a user scope', async () => {
    await h.call('pro', 'get_account_usage');
    expect(await db.tx({ userId: TOKENS.pro.userId }, (q) => q('select * from clienthunt.audit_log'))).toHaveLength(0);
    expect((await db.tx('system', (q) => q('select * from clienthunt.audit_log'))).length).toBeGreaterThan(0);
    await expect(db.tx({ userId: 'u' }, (q) => q(`insert into clienthunt.processed_billing_events (id) values ('evt_x')`))).rejects.toThrow(/row-level security/);
  });

  it('no scope means no rows', async () => {
    const rows = await db.tx({ userId: '' }, (q) => q('select * from clienthunt.prospects'));
    expect(rows).toHaveLength(0);
  });
});

describe('the full product on Postgres', () => {
  it('runs the research → contacts → score → outreach → export workflow', async () => {
    const { prospect } = ok<{ prospect: { id: string } }>(await h.call('pro', 'save_prospect', { business_name: "Joe's Plumbing", website: site.url, tags: ['plumbers'] }));
    const dup = ok<{ duplicate: boolean }>(await h.call('pro', 'save_prospect', { business_name: 'Joe again', website: `${site.url}/contact` }));
    expect(dup.duplicate).toBe(true);
    ok(await h.call('pro', 'analyze_business_pain_points', { prospect_id: prospect.id }));
    ok(await h.call('pro', 'find_business_contacts', { prospect_id: prospect.id }));
    const score = ok<{ score: number }>(await h.call('pro', 'score_opportunity', { prospect_id: prospect.id, freelancer_services: ['web_design', 'seo'] }));
    expect(score.score).toBeGreaterThan(0);
    const brief = ok<{ groundedFacts: { findingId: string }[] }>(await h.call('pro', 'generate_outreach', { prospect_id: prospect.id, freelancer: { name: 'Sam', services: ['web_design'] } }));
    const draft = ok<{ draftId: string }>(
      await h.call('pro', 'save_outreach_draft', { prospect_id: prospect.id, channel: 'email', body: 'Hello, I noticed a couple of things on your site.', grounded_finding_ids: [brief.groundedFacts[0]!.findingId] }),
    );
    ok(await h.call('pro', 'record_outreach_event', { prospect_id: prospect.id, draft_id: draft.draftId, event_type: 'sent_manually' }));
    const list = ok<{ prospects: { id: string; status: string; findings?: unknown[] }[] }>(await h.call('pro', 'list_saved_prospects', { status: 'contacted', include_details: true }));
    expect(list.prospects.map((p) => p.id)).toContain(prospect.id);
    const csv = ok<{ csv: string; rowCount: number }>(await h.call('pro', 'export_prospects', { prospect_ids: [prospect.id] }));
    expect(csv.rowCount).toBe(1);
    const del = ok<{ deletedDrafts: number; deletedEvents: number }>(await h.call('pro', 'delete_prospect', { prospect_id: prospect.id }));
    expect(del).toMatchObject({ deletedDrafts: 1, deletedEvents: 1 });
  });

  it('keeps usage across server restarts and enforces limits', async () => {
    await h.call('free', 'get_account_usage');
    for (let i = 0; i < PLANS.free.monthlyLimits.research_runs; i++) ok(await h.call('free', 'analyze_business_pain_points', { url: site.url }));
    expect(errorOf(await h.call('free', 'analyze_business_pain_points', { url: site.url })).code).toBe('USAGE_LIMIT_REACHED');
    // A fresh server on the same database sees the same usage.
    const restarted = await startHarness({ db });
    try {
      expect(errorOf(await restarted.call('free', 'analyze_business_pain_points', { url: site.url })).code).toBe('USAGE_LIMIT_REACHED');
    } finally {
      await restarted.close();
    }
  });

  it('never over-reserves under concurrent requests', async () => {
    const usage = new UsageService(new PgUsageRepository(db));
    const ent = await new EntitlementService(new PgSubscriptionRepository(db)).resolve('race-user');
    const attempts = await Promise.allSettled(Array.from({ length: 15 }, () => usage.reserve(ent, 'searches', 1)));
    expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(PLANS.free.monthlyLimits.searches);
  });

  it('stores subscriptions and finds them by billing subscription ID for webhooks', async () => {
    const repo = new PgSubscriptionRepository(db);
    const now = new Date();
    await repo.upsert({
      userId: 'billing-user', planId: 'premium', status: 'active', interval: 'year', currentPeriodStart: now,
      currentPeriodEnd: new Date(now.getTime() + 365 * 86_400_000), cancelAtPeriodEnd: false, billingProvider: 'bachs',
      billingSubscriptionId: 'sub_pg_1', billingCustomerId: 'cust_1', updatedAt: now,
    });
    expect((await repo.findByBillingSubscriptionId('sub_pg_1'))).toMatchObject({ userId: 'billing-user', planId: 'premium', interval: 'year' });
    expect((await repo.get('billing-user'))?.billingCustomerId).toBe('cust_1');
  });

  it('deletes data past its retention period', async () => {
    await db.raw(`insert into clienthunt.searches (id, user_id, data, created_at, updated_at) values (gen_random_uuid(), 'old-user', '{}'::jsonb, now() - interval '100 days', now())`);
    await db.raw(`insert into clienthunt.audit_log (id, at, user_id, action, outcome) values (gen_random_uuid(), now() - interval '400 days', null, 'old', 'success')`);
    const r = await pruneExpired(db);
    expect(r.searches).toBeGreaterThanOrEqual(1);
    expect(r.audit).toBeGreaterThanOrEqual(1);
  });

  it('reports database health', async () => {
    const res = await fetch(`${h.url}/healthz`);
    expect(await res.json()).toMatchObject({ status: 'ok', database: 'ok' });
  });
});
