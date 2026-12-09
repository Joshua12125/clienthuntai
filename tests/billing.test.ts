import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseSubscription } from '../src/billing/bachs.js';
import { BillingCatalog, syncCatalog } from '../src/billing/catalog.js';
import { loadConfig } from '../src/config/env.js';
import { ALL_TOOLS } from '../src/mcp/server.js';
import { runTool } from '../src/mcp/toolRunner.js';
import { annualCents, buildCatalog, CATALOG, loadCatalog, PLANS } from '../src/subscriptions/plans.js';
import { usageWindow } from '../src/subscriptions/subscriptions.js';
import { FakeBachs, type FakeSub } from './fakeBachs.js';
import { ok, startHarness, TOKENS, type Harness } from './helpers.js';

const DAY = 86_400_000;
const rawPlans = () => JSON.parse(readFileSync(new URL('../config/plans.json', import.meta.url), 'utf8'));

describe('central plan configuration', () => {
  it('holds the confirmed prices and derives annual prices with a 10% discount', () => {
    expect(PLANS.free.prices.month.amount).toBe('0.00');
    expect(PLANS.pro.prices.month.amount).toBe('5.00');
    expect(PLANS.premium.prices.month.amount).toBe('15.00');
    expect(PLANS.pro.prices.year.amount).toBe('54.00'); // 5 x 12 = 60, less 10%
    expect(PLANS.premium.prices.year.amount).toBe('162.00'); // 15 x 12 = 180, less 10%
    expect(PLANS.pro.annualDiscountPercent).toBe(10);
  });

  it('computes annual prices in integer cents', () => {
    expect(annualCents(999, 10)).toBe(10789); // 119.88 x 0.9 = 107.892 -> 107.89
    expect(annualCents(500, 0)).toBe(6000);
  });

  it('rejects invalid plan files at startup', () => {
    const bad = (mutate: (c: any) => void) => {
      const c = rawPlans();
      mutate(c);
      return () => buildCatalog(c);
    };
    expect(bad((c) => (c.plans.free.monthlyPrice = '1.00'))).toThrow(/free must cost 0.00/);
    expect(bad((c) => (c.plans.pro.monthlyPrice = 5))).toThrow(/monthlyPrice/);
    expect(bad((c) => (c.plans.pro.monthlyPrice = '5'))).toThrow(/two places/);
    expect(bad((c) => delete c.plans.pro.monthlyLimits.exports)).toThrow(/exports/);
    expect(bad((c) => (c.plans.pro.rank = 5))).toThrow(/ranks must order/);
    expect(bad((c) => (c.plans.pro.features = ['teleport']))).toThrow(/features/);
    expect(bad((c) => (c.annualDiscountPercent = 150))).toThrow(/annualDiscountPercent/);
  });

  it('lets a plan override the annual discount and loads from a custom path', () => {
    const c = rawPlans();
    c.plans.premium.annualDiscountPercent = 20;
    expect(buildCatalog(c).plans.premium.prices.year.amount).toBe('144.00');
    expect(loadCatalog().plans.pro.prices.month.amount).toBe('5.00');
  });

  it('keeps monthly usage windows inside an annual subscription', () => {
    const start = new Date('2027-01-15T10:00:00Z');
    const end = new Date('2028-01-15T10:00:00Z');
    expect(usageWindow(start, end, new Date('2027-01-20T00:00:00Z'))).toEqual({ start, end: new Date('2027-02-15T10:00:00Z') });
    expect(usageWindow(start, end, new Date('2027-06-30T00:00:00Z'))).toEqual({ start: new Date('2027-06-15T10:00:00Z'), end: new Date('2027-07-15T10:00:00Z') });
    expect(usageWindow(start, end, new Date('2027-12-20T00:00:00Z'))).toEqual({ start: new Date('2027-12-15T10:00:00Z'), end });
    const mEnd = new Date('2027-02-15T10:00:00Z');
    expect(usageWindow(start, mEnd, new Date('2027-02-01T00:00:00Z'))).toEqual({ start, end: mEnd });
  });
});

describe('billing configuration safety', () => {
  const base = { BILLING_PROVIDER: 'bachs', BACHS_WEBHOOK_SECRETS: 's', BILLING_SUCCESS_URL: 'https://x.test/ok', BILLING_CANCEL_URL: 'https://x.test/no', AUTH_MODE: 'dev' };
  it('refuses live keys outside production', () => {
    expect(() => loadConfig({ ...base, BACHS_API_KEY: 'sk_live_abc' })).toThrow(/live Bachs keys/);
    expect(loadConfig({ ...base, BACHS_API_KEY: 'sk_sandbox_abc' }).BILLING_PROVIDER).toBe('bachs');
  });
  it('requires a webhook secret and return URLs', () => {
    expect(() => loadConfig({ BILLING_PROVIDER: 'bachs', BACHS_API_KEY: 'sk_sandbox_abc', AUTH_MODE: 'dev' })).toThrow(/webhook signing secret[\s\S]*BILLING_SUCCESS_URL/);
  });
  it('the catalog file must match the key environment', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cat-'));
    const c = new BillingCatalog('sandbox');
    c.save(join(dir, 'c.json'));
    expect(() => BillingCatalog.load(join(dir, 'c.json'), 'production')).toThrow(/is for sandbox/);
  });
});

let fake: FakeBachs;
let h: Harness;
let catalogPath: string;
const auth = (k: keyof typeof TOKENS) => ({ Authorization: `Bearer ${TOKENS[k].token}` });

async function harness() {
  catalogPath = join(mkdtempSync(join(tmpdir(), 'billing-')), 'catalog.json');
  return startHarness({
    config: {
      BILLING_PROVIDER: 'bachs',
      BACHS_API_KEY: 'sk_sandbox_test_key',
      BACHS_WEBHOOK_SECRETS: `old_secret,${fake.webhookSecret}`,
      BACHS_API_BASE_URL: fake.url,
      BILLING_CATALOG_PATH: catalogPath,
      BILLING_SUCCESS_URL: 'https://clienthunt.test/billing/success',
      BILLING_CANCEL_URL: 'https://clienthunt.test/billing/cancel',
    },
  });
}

describe('Bachs catalog sync', () => {
  beforeEach(async () => {
    fake = await new FakeBachs().start();
    h = await harness();
  });
  afterEach(async () => {
    await h.close();
    await fake.stop();
  });

  it('dry run changes nothing; apply creates one product per paid plan and billing cycle', async () => {
    const dry = await syncCatalog(h.deps.billing, h.deps.billingCatalog!, CATALOG, { apply: false });
    expect(dry.map((a) => a.action)).toEqual(['create', 'create', 'create', 'create']);
    expect(fake.products).toHaveLength(0);

    const applied = await syncCatalog(h.deps.billing, h.deps.billingCatalog!, CATALOG, { apply: true });
    expect(applied.every((a) => a.action === 'create' && a.productId)).toBe(true);
    const byName = Object.fromEntries(fake.products.map((p) => [p.name, p]));
    expect(byName['ClientHunt Pro (Monthly)']).toMatchObject({ price: { amount: '5.00', currency: 'USD', price_type: 'fixed' }, billing_cycle: { interval: 'month', frequency: 1 } });
    expect(byName['ClientHunt Pro (Annual)']).toMatchObject({ price: { amount: '54.00' }, billing_cycle: { interval: 'year', frequency: 1 } });
    expect(byName['ClientHunt Premium (Monthly)']!.price.amount).toBe('15.00');
    expect(byName['ClientHunt Premium (Annual)']!.price.amount).toBe('162.00');
    expect(fake.requests.filter((r) => r.method === 'POST').every((r) => r.idempotencyKey?.startsWith('clienthunt-product-'))).toBe(true);
    expect(fake.requests[0]!.auth).toBe('Bearer sk_sandbox_test_key');
    expect(h.deps.billingCatalog!.problems(CATALOG)).toEqual([]);

    const again = await syncCatalog(h.deps.billing, h.deps.billingCatalog!, CATALOG, { apply: true });
    expect(again.every((a) => a.action === 'ok')).toBe(true);
    expect(fake.products).toHaveLength(4);
  });

  it('a price change creates a new product version and keeps the old one for existing subscribers', async () => {
    await syncCatalog(h.deps.billing, h.deps.billingCatalog!, CATALOG, { apply: true });
    const oldPro = h.deps.billingCatalog!.current('pro', 'month')!.productId;
    const raised = rawPlans();
    raised.plans.pro.monthlyPrice = '6.00';
    const newPlans = buildCatalog(raised);
    expect(h.deps.billingCatalog!.problems(newPlans)).toHaveLength(2);
    const actions = await syncCatalog(h.deps.billing, h.deps.billingCatalog!, newPlans, { apply: true });
    const proMonth = actions.find((a) => a.planId === 'pro' && a.interval === 'month')!;
    expect(proMonth).toMatchObject({ action: 'replace', previousProductId: oldPro, amount: '6.00' });
    expect(h.deps.billingCatalog!.current('pro', 'month')!.amount).toBe('6.00');
    expect(h.deps.billingCatalog!.byProductId(oldPro)).toMatchObject({ current: false, amount: '5.00' });
    expect(actions.find((a) => a.planId === 'pro' && a.interval === 'year')!.amount).toBe('64.80');
  });

  it('adopts identical existing Bachs products instead of duplicating them', async () => {
    await syncCatalog(h.deps.billing, h.deps.billingCatalog!, CATALOG, { apply: true });
    const fresh = new BillingCatalog('sandbox');
    const actions = await syncCatalog(h.deps.billing, fresh, CATALOG, { apply: true });
    expect(actions.every((a) => a.action === 'adopt')).toBe(true);
    expect(fake.products).toHaveLength(4);
  });

  it('checkout is refused while Bachs prices differ from the plan config', async () => {
    const res = await request(h.url).post('/billing/checkout').set(auth('free')).send({ plan: 'pro', email: 'a@b.test' });
    expect(res.status).toBe(503);
  });
});

describe('subscription lifecycle with Bachs', () => {
  beforeAll(async () => {
    fake = await new FakeBachs().start();
  });
  afterAll(async () => fake.stop());
  beforeEach(async () => {
    h = await harness();
    await syncCatalog(h.deps.billing, h.deps.billingCatalog!, CATALOG, { apply: true });
  });
  afterEach(async () => h.close());

  const planOf = async (k: keyof typeof TOKENS) => ok<{ plan: string; usage: Record<string, { used: number; limit: number }> }>(await h.call(k, 'get_account_usage'));
  const sendHook = (w: { body: string; headers: Record<string, string> }) => request(h.url).post('/webhooks/bachs').set(w.headers).send(w.body);
  const period = (offsetDays = 0, lengthDays = 30) => {
    const start = new Date(Date.now() + offsetDays * DAY - DAY);
    return { start, end: new Date(start.getTime() + lengthDays * DAY) };
  };

  async function subscribe(k: keyof typeof TOKENS, plan: 'pro' | 'premium', interval: 'month' | 'year' = 'month'): Promise<FakeSub> {
    const res = await request(h.url).post('/billing/checkout').set(auth(k)).send({ plan, interval, email: `${k}@users.test` });
    expect(res.status).toBe(200);
    const { start, end } = period(0, interval === 'year' ? 365 : 30);
    const sub = fake.completeCheckout(res.body.checkoutId, { start, end });
    expect((await sendHook(fake.webhook('customer.subscription.created', sub))).status).toBe(200);
    return sub;
  }

  it('GET /billing/plans publishes prices from the central config', async () => {
    const res = await request(h.url).get('/billing/plans');
    const pro = res.body.plans.find((p: any) => p.id === 'pro');
    expect(pro).toMatchObject({ monthly: { amount: '5.00' }, annual: { amount: '54.00', discountPercent: 10, monthlyEquivalent: '4.50' } });
    expect(res.body.plans.map((p: any) => p.id)).toEqual(['free', 'pro', 'premium']);
  });

  it('checkout requires sign-in and uses the correct product and price', async () => {
    expect((await request(h.url).post('/billing/checkout').send({ plan: 'pro' })).status).toBe(401);
    const res = await request(h.url).post('/billing/checkout').set(auth('free')).send({ plan: 'premium', interval: 'year', email: 'free@users.test' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ plan: 'premium', interval: 'year', amount: '162.00', currency: 'USD' });
    expect(res.body.checkoutUrl).toMatch(/^https:\/\/checkout\.bachs\.test\//);
    const sent = fake.checkouts.at(-1)!.body;
    const product = fake.products.find((p) => p.id === sent.product_cart[0].product_id)!;
    expect(product).toMatchObject({ name: 'ClientHunt Premium (Annual)', price: { amount: '162.00' } });
    expect(sent).toMatchObject({ customer: { email: 'free@users.test' }, metadata: { clienthunt_user_id: 'user-free' }, success_url: 'https://clienthunt.test/billing/success' });
    expect(fake.requests.at(-1)!.idempotencyKey).toBe(sent.reference);
  });

  it('rejects unknown plans and unknown fields', async () => {
    expect((await request(h.url).post('/billing/checkout').set(auth('free')).send({ plan: 'free' })).status).toBe(400);
    expect((await request(h.url).post('/billing/checkout').set(auth('free')).send({ plan: 'pro', price: '0.01' })).status).toBe(400);
  });

  it('activates the paid plan only after a verified webhook, and enforces its limits', async () => {
    const res = await request(h.url).post('/billing/checkout').set(auth('pro')).send({ plan: 'pro', email: 'p@users.test' });
    expect((await planOf('pro')).plan).toBe('free'); // redirect alone grants nothing
    const { start, end } = period();
    const sub = fake.completeCheckout(res.body.checkoutId, { start, end });
    expect((await sendHook(fake.webhook('customer.subscription.created', sub))).body.status).toBe('applied');
    const u = await planOf('pro');
    expect(u.plan).toBe('pro');
    expect(u.usage['contact_lookups']!.limit).toBe(PLANS.pro.monthlyLimits.contact_lookups);
    const again = await request(h.url).post('/billing/checkout').set(auth('pro')).send({ plan: 'premium', email: 'p@users.test' });
    expect(again.status).toBe(409);
  });

  it('rejects forged, stale and replayed webhooks; accepts the previous secret during rotation', async () => {
    const res = await request(h.url).post('/billing/checkout').set(auth('premium')).send({ plan: 'premium', email: 'x@users.test' });
    const { start, end } = period();
    const sub = fake.completeCheckout(res.body.checkoutId, { start, end });
    expect((await sendHook(fake.webhook('customer.subscription.created', sub, { secret: 'attacker' }))).status).toBe(400);
    expect((await sendHook(fake.webhook('customer.subscription.created', sub, { timestamp: Math.floor(Date.now() / 1000) - 3600 }))).status).toBe(400);
    const tampered = fake.webhook('customer.subscription.created', sub);
    expect((await sendHook({ ...tampered, body: tampered.body.replace('"active"', '"trialing"') })).status).toBe(400);
    expect((await request(h.url).post('/webhooks/bachs').set('Content-Type', 'application/json').send('{}')).status).toBe(400);
    expect((await planOf('premium')).plan).toBe('free');
    const good = fake.webhook('customer.subscription.created', sub, { id: 'evt_fixed', secret: 'old_secret' });
    expect((await sendHook(good)).body.status).toBe('applied');
    expect((await sendHook(good)).body.status).toBe('duplicate');
    expect((await planOf('premium')).plan).toBe('premium');
  });

  it('never grants a plan when the subscription price or product does not match the catalogue', async () => {
    const res = await request(h.url).post('/billing/checkout').set(auth('other')).send({ plan: 'premium', email: 'o@users.test' });
    const { start, end } = period();
    const sub = fake.completeCheckout(res.body.checkoutId, { start, end });
    sub.amount = '1.00';
    await sendHook(fake.webhook('customer.subscription.created', sub));
    expect((await planOf('other')).plan).toBe('free');
    expect((h.deps.audit as any).entries.some((e: any) => e.action === 'billing.price_mismatch')).toBe(true);
    const unknown = { ...sub, amount: '15.00', product_id: 'prod_not_ours' };
    await sendHook(fake.webhook('customer.subscription.created', unknown));
    expect((await planOf('other')).plan).toBe('free');
  });

  it('upgrades Pro to Premium immediately with a prorated charge', async () => {
    await subscribe('pro', 'pro');
    const res = await request(h.url).post('/billing/change-plan').set(auth('pro')).send({ plan: 'premium' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ plan: 'premium', effective: 'now' });
    const patch = fake.requests.filter((r) => r.method === 'PATCH').at(-1)!;
    expect(patch.body).toEqual({ product_id: h.deps.billingCatalog!.current('premium', 'month')!.productId, proration_behavior: 'invoice_now' });
    expect(patch.idempotencyKey).toBeTruthy();
    expect((await planOf('pro')).plan).toBe('premium');
  });

  it('downgrades Premium to Pro at the end of the paid period', async () => {
    const sub = await subscribe('premium', 'premium');
    const res = await request(h.url).post('/billing/change-plan').set(auth('premium')).send({ plan: 'pro' });
    expect(res.body).toMatchObject({ plan: 'pro', effective: 'period_end', subscription: { planId: 'premium', pendingPlanId: 'pro' } });
    expect(fake.requests.filter((r) => r.method === 'PATCH').at(-1)!.body.proration_behavior).toBe('none');
    // A late webhook for the same period must not take Premium away early.
    await sendHook(fake.webhook('customer.subscription.updated', fake.subscriptions.get(sub.id)!));
    expect((await planOf('premium')).plan).toBe('premium');
    // Renewal: new period on the Pro product.
    const renewed = fake.subscriptions.get(sub.id)!;
    renewed.current_period_start = renewed.current_period_end;
    renewed.current_period_end = new Date(new Date(renewed.current_period_end).getTime() + 30 * DAY).toISOString();
    await sendHook(fake.webhook('invoice.paid', { subscription_id: sub.id }));
    expect((await planOf('premium')).plan).toBe('pro');
    expect((await h.deps.billingService.getSubscription('user-premium')).pendingPlanId).toBeNull();
  });

  it('switching monthly to annual is staged for the next renewal', async () => {
    await subscribe('pro', 'pro');
    const res = await request(h.url).post('/billing/change-plan').set(auth('pro')).send({ plan: 'pro', interval: 'year' });
    expect(res.body).toMatchObject({ effective: 'period_end', subscription: { planId: 'pro', interval: 'month', pendingInterval: 'year' } });
  });

  it('cancellation keeps access until the period ends, then falls back to Free', async () => {
    const sub = await subscribe('pro', 'pro');
    const res = await request(h.url).post('/billing/cancel').set(auth('pro')).send({});
    expect(res.status).toBe(200);
    expect(fake.requests.filter((r) => r.method === 'DELETE').at(-1)!.body).toMatchObject({ cancel_at_period_end: true });
    expect(res.body.subscription).toMatchObject({ planId: 'pro', cancelAtPeriodEnd: true });
    expect((await planOf('pro')).plan).toBe('pro');
    const ended = { ...fake.subscriptions.get(sub.id)!, status: 'canceled', current_period_start: new Date(Date.now() - 31 * DAY).toISOString(), current_period_end: new Date(Date.now() - DAY).toISOString() };
    await sendHook(fake.webhook('customer.subscription.deleted', ended));
    expect((await planOf('pro')).plan).toBe('free');
  });

  it('failed renewals keep access during the grace period, then end it', async () => {
    const sub = await subscribe('pro', 'pro');
    const s = fake.subscriptions.get(sub.id)!;
    s.status = 'past_due';
    s.current_period_end = new Date(Date.now() - DAY).toISOString();
    s.current_period_start = new Date(Date.now() - 31 * DAY).toISOString();
    await sendHook(fake.webhook('invoice.payment_failed', { subscription_id: sub.id }));
    expect((await planOf('pro')).plan).toBe('pro');
    s.status = 'unpaid';
    await sendHook(fake.webhook('customer.subscription.updated', s));
    expect((await planOf('pro')).plan).toBe('free');
    // Recovery payment reactivates.
    s.status = 'active';
    s.current_period_start = new Date(Date.now() - DAY).toISOString();
    s.current_period_end = new Date(Date.now() + 29 * DAY).toISOString();
    await sendHook(fake.webhook('invoice.paid', { subscription_id: sub.id }));
    expect((await planOf('pro')).plan).toBe('pro');
  });

  it('renewals start a new usage window', async () => {
    const sub = await subscribe('pro', 'pro');
    await h.call('pro', 'verify_business_contacts', { emails: ['a@x.test'] });
    expect((await planOf('pro')).usage['contact_verifications']!.used).toBe(1);
    const s = fake.subscriptions.get(sub.id)!;
    s.current_period_start = new Date(Date.now() - 60_000).toISOString();
    s.current_period_end = new Date(Date.now() + 30 * DAY).toISOString();
    await sendHook(fake.webhook('invoice.paid', { subscription_id: sub.id }));
    expect((await planOf('pro')).usage['contact_verifications']!.used).toBe(0);
  });

  it('ignores out-of-order subscription events', async () => {
    const sub = await subscribe('pro', 'pro');
    const newer = fake.webhook('customer.subscription.updated', { ...sub, cancel_at_period_end: true }, { createdAt: new Date(Date.now() + 1000) });
    const older = fake.webhook('customer.subscription.updated', { ...sub, cancel_at_period_end: false }, { createdAt: new Date(Date.now() - 60_000) });
    await sendHook(newer);
    expect((await sendHook(older)).body.status).toBe('ignored');
    expect((await h.deps.billingService.getSubscription('user-pro')).cancelAtPeriodEnd).toBe(true);
  });

  it('opens the Bachs customer portal for subscribers only', async () => {
    expect((await request(h.url).post('/billing/portal').set(auth('free')).send({})).status).toBe(404);
    await subscribe('pro', 'pro');
    const res = await request(h.url).post('/billing/portal').set(auth('pro')).send({});
    expect(res.body.url).toMatch(/^https:\/\/portal\.bachs\.test\/cust_/);
  });

  it('enforces one shared allowance whether the user calls from Claude or ChatGPT', async () => {
    await subscribe('pro', 'pro');
    const def = ALL_TOOLS.find((t) => t.name === 'verify_business_contacts')!;
    const fromClient = (clientId: string) => ({ authInfo: { token: 't', clientId, scopes: [], extra: { userId: 'user-pro' } } }) as never;
    ok(await runTool(def, { emails: ['a@x.test'] }, fromClient('claude'), h.deps));
    ok(await runTool(def, { emails: ['b@x.test'] }, fromClient('chatgpt'), h.deps));
    expect((await planOf('pro')).usage['contact_verifications']!.used).toBe(2);
  });
});

describe('billing stays out of the AI clients', () => {
  it('no MCP tool starts checkout, shows prices or changes plans', () => {
    for (const t of ALL_TOOLS) expect(t.name).not.toMatch(/checkout|billing|subscri|upgrade|plan/);
  });

  it('webhook payloads are parsed from either the API object or the event data shape', () => {
    const api = parseSubscription({ id: 'sub_1', product_id: 'prod_1', status: 'active', cancel_at_period_end: false });
    const hook = parseSubscription({ subscription_id: 'sub_1', customer: { customer_id: 'cust_1' }, items: [{ product_id: 'prod_1' }], status: 'past_due' });
    expect(api).toMatchObject({ id: 'sub_1', productId: 'prod_1' });
    expect(hook).toMatchObject({ id: 'sub_1', productId: 'prod_1', customerId: 'cust_1', status: 'past_due' });
  });
});
