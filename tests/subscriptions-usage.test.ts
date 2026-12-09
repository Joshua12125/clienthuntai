import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CATALOG, PLANS } from '../src/subscriptions/plans.js';
import { EntitlementService, MemorySubscriptionRepository } from '../src/subscriptions/subscriptions.js';
import { MemoryUsageRepository, UsageService } from '../src/usage/usage.js';
import { errorOf, ok, startHarness, startSite, STRONG_SITE_HTML, type Harness } from './helpers.js';

let h: Harness;
let site: Awaited<ReturnType<typeof startSite>>;
let blockedSite: Awaited<ReturnType<typeof startSite>>;
beforeAll(async () => {
  h = await startHarness({ config: { EXPOSE_UNCONFIGURED_TOOLS: 'true' } });
  site = await startSite({ '/': STRONG_SITE_HTML });
  blockedSite = await startSite({ '/': STRONG_SITE_HTML }, 'User-agent: *\nDisallow: /\n');
  await h.setPlan('pro', 'pro');
  await h.setPlan('premium', 'premium');
});
afterAll(async () => {
  await h.close();
  await site.close();
  await blockedSite.close();
});

describe('plan permissions', () => {
  it('new users are provisioned on the free plan', async () => {
    const u = ok<{ plan: string; savedProspects: { limit: number } }>(await h.call('free', 'get_account_usage'));
    expect(u.plan).toBe('free');
    expect(u.savedProspects.limit).toBe(PLANS.free.maxSavedProspects);
  });

  it('free users cannot use contact discovery or verification', async () => {
    const r1 = errorOf(await h.call('free', 'find_business_contacts', { url: site.url }));
    expect(r1.code).toBe('FEATURE_NOT_IN_PLAN');
    expect(r1.message).not.toMatch(/upgrade/i);
    expect(r1.details?.['feature']).toBe('contact_discovery');
    expect(errorOf(await h.call('free', 'verify_business_contacts', { emails: ['a@b.test'] })).code).toBe('FEATURE_NOT_IN_PLAN');
  });

  it('deep research needs Pro; Pro can run it', async () => {
    expect(errorOf(await h.call('free', 'research_business', { url: site.url, depth: 'deep' })).code).toBe('FEATURE_NOT_IN_PLAN');
    const r = ok<{ pages: unknown[] }>(await h.call('pro', 'research_business', { url: site.url, depth: 'deep' }));
    expect(r.pages.length).toBeGreaterThan(0);
  });

  it('background opportunity searches are Premium only', async () => {
    const q = { kind: 'businesses', business_query: { services: ['seo'] } };
    expect(errorOf(await h.call('pro', 'create_opportunity_search', q)).code).toBe('FEATURE_NOT_IN_PLAN');
    // Premium passes the plan check and reaches the (unconfigured) provider.
    expect(errorOf(await h.call('premium', 'create_opportunity_search', q)).code).toBe('PROVIDER_NOT_CONFIGURED');
  });

  it('a plan claim in the request cannot change permissions', async () => {
    const r = await h.call('free', 'find_business_contacts', { url: site.url, plan: 'premium' });
    expect(r.isError).toBe(true);
  });
});

describe('usage limits', () => {
  it('blocks the free plan after its monthly research allowance, with reset date', async () => {
    const limit = PLANS.free.monthlyLimits.research_runs;
    for (let i = 0; i < limit; i++) ok(await h.call('free', 'analyze_business_pain_points', { url: site.url }));
    const err = errorOf(await h.call('free', 'analyze_business_pain_points', { url: site.url }));
    expect(err.code).toBe('USAGE_LIMIT_REACHED');
    expect(err.details).toMatchObject({ meter: 'research_runs', used: limit, limit });
    expect(err.details?.['resetsAt']).toBeTruthy();
  });

  it('does not charge when the site blocks us via robots.txt', async () => {
    const before = ok<{ usage: { research_runs: { used: number } } }>(await h.call('pro', 'get_account_usage')).usage.research_runs.used;
    expect(errorOf(await h.call('pro', 'research_business', { url: blockedSite.url })).code).toBe('ROBOTS_DISALLOWED');
    const after = ok<{ usage: { research_runs: { used: number } } }>(await h.call('pro', 'get_account_usage')).usage.research_runs.used;
    expect(after).toBe(before);
  });

  it('charges verification per address', async () => {
    const r = ok<{ results: unknown[] }>(await h.call('pro', 'verify_business_contacts', { emails: ['a@x.test', 'b@x.test', 'A@x.test'] }));
    expect(r.results).toHaveLength(2);
    const u = ok<{ usage: { contact_verifications: { used: number } } }>(await h.call('pro', 'get_account_usage'));
    expect(u.usage.contact_verifications.used).toBe(2);
  });

  it('enforces the saved-prospect storage cap', async () => {
    const cap = PLANS.free.maxSavedProspects;
    for (let i = 0; i < cap; i++) ok(await h.call('free', 'save_prospect', { business_name: `Biz ${i}`, website: `biz${i}.test` }));
    const err = errorOf(await h.call('free', 'save_prospect', { business_name: 'One too many', website: 'toomany.test' }));
    expect(err.code).toBe('STORAGE_LIMIT_REACHED');
    // Saving a duplicate is still fine and returns the existing record.
    const dup = ok<{ duplicate: boolean }>(await h.call('free', 'save_prospect', { business_name: 'Biz 0 again', website: 'https://www.biz0.test/about' }));
    expect(dup.duplicate).toBe(true);
  });

  it('concurrent reservations never exceed the limit', async () => {
    const repo = new MemoryUsageRepository();
    const usage = new UsageService(repo);
    const ent = await new EntitlementService(new MemorySubscriptionRepository()).resolve('race-user');
    const attempts = await Promise.allSettled(Array.from({ length: 20 }, () => usage.reserve(ent, 'searches', 1)));
    expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(PLANS.free.monthlyLimits.searches);
  });

  it('released reservations free the units; refunds return committed units', async () => {
    const repo = new MemoryUsageRepository();
    const usage = new UsageService(repo);
    const ent = await new EntitlementService(new MemorySubscriptionRepository()).resolve('refund-user');
    const r1 = await usage.reserve(ent, 'outreach_drafts', 5);
    await expect(usage.reserve(ent, 'outreach_drafts', 1)).rejects.toThrow(/limit reached/);
    await usage.release(r1);
    const r2 = await usage.reserve(ent, 'outreach_drafts', 2);
    await usage.commit(r2, 't');
    await usage.refund(r2, 'test');
    expect((await usage.summary(ent)).outreach_drafts!.used).toBe(0);
  });
});

describe('subscription lifecycle', () => {
  const day = 86_400_000;
  const base = new Date('2027-03-15T00:00:00Z');

  async function entFor(status: 'active' | 'past_due' | 'canceled' | 'expired', periodEnd: Date, now: Date) {
    const repo = new MemorySubscriptionRepository();
    await repo.upsert({
      userId: 'u',
      planId: 'pro',
      status,
      interval: 'month',
      currentPeriodStart: new Date(periodEnd.getTime() - 30 * day),
      currentPeriodEnd: periodEnd,
      cancelAtPeriodEnd: false,
      updatedAt: now,
    });
    return new EntitlementService(repo, () => now).resolve('u');
  }

  it('active paid plan within period gets paid features', async () => {
    const e = await entFor('active', new Date(base.getTime() + 10 * day), base);
    expect(e.plan.id).toBe('pro');
  });

  it('expired or lapsed subscriptions fall back to free', async () => {
    expect((await entFor('expired', new Date(base.getTime() + 10 * day), base)).plan.id).toBe('free');
    const lapsed = await entFor('active', new Date(base.getTime() - day), base);
    expect(lapsed.plan.id).toBe('free');
    expect(lapsed.downgradedFromLapsedPlan).toBe(true);
  });

  it('past_due keeps access for the grace period only', async () => {
    const end = new Date(base.getTime() - day);
    expect((await entFor('past_due', end, base)).plan.id).toBe('pro');
    expect((await entFor('past_due', end, new Date(base.getTime() + CATALOG.pastDueGraceDays * day))).plan.id).toBe('free');
  });

  it('canceled keeps access until the paid period ends', async () => {
    const end = new Date(base.getTime() + 3 * day);
    expect((await entFor('canceled', end, base)).plan.id).toBe('pro');
    expect((await entFor('canceled', end, new Date(base.getTime() + 4 * day))).plan.id).toBe('free');
  });

  it('free plan usage window rolls over each calendar month', async () => {
    const repo = new MemorySubscriptionRepository();
    let now = new Date('2027-01-20T10:00:00Z');
    const svc = new EntitlementService(repo, () => now);
    expect((await svc.resolve('m')).periodStart.toISOString()).toBe('2027-01-01T00:00:00.000Z');
    now = new Date('2027-02-02T10:00:00Z');
    expect((await svc.resolve('m')).periodStart.toISOString()).toBe('2027-02-01T00:00:00.000Z');
  });

});
