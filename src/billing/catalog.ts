import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { PAID_PLAN_IDS, BILLING_INTERVALS, toCents, type BillingInterval, type PaidPlanId, type PlanCatalog } from '../subscriptions/plans.js';
import type { BillingProvider, ProviderProduct } from './billingProvider.js';

/**
 * Maps ClientHunt plans to Bachs products. Bachs has one price and one billing
 * cycle per product, so each paid plan has a monthly and an annual product.
 *
 * Prices are never edited in place: when config/plans.json changes a price, the
 * sync creates a new product version and marks it current. Older versions stay
 * in this file (current=false) so renewals of existing subscribers still map to
 * the right plan. Product IDs differ between sandbox and live, hence one file
 * per environment (config/billing-catalog.<env>.json).
 */

const EntrySchema = z.object({
  productId: z.string().min(1),
  planId: z.enum(['pro', 'premium']),
  interval: z.enum(BILLING_INTERVALS),
  amount: z.string(),
  currency: z.literal('USD'),
  current: z.boolean(),
  name: z.string(),
  createdAt: z.string(),
});
export type CatalogEntry = z.infer<typeof EntrySchema>;

const FileSchema = z.object({
  provider: z.literal('bachs'),
  environment: z.enum(['sandbox', 'production']),
  products: z.array(EntrySchema),
});

export function productName(planName: string, interval: BillingInterval) {
  return `ClientHunt ${planName} (${interval === 'month' ? 'Monthly' : 'Annual'})`;
}

export class BillingCatalog {
  constructor(
    public readonly environment: 'sandbox' | 'production',
    private entries: CatalogEntry[] = [],
  ) {}

  static load(path: string, environment: 'sandbox' | 'production'): BillingCatalog {
    if (!existsSync(path)) return new BillingCatalog(environment);
    const file = FileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    if (file.environment !== environment) {
      throw new Error(`${path} is for ${file.environment} but the Bachs key is for ${environment}`);
    }
    return new BillingCatalog(environment, file.products);
  }

  save(path: string) {
    writeFileSync(path, JSON.stringify({ provider: 'bachs', environment: this.environment, products: this.entries }, null, 2) + '\n');
  }

  all(): readonly CatalogEntry[] {
    return this.entries;
  }

  current(planId: PaidPlanId, interval: BillingInterval): CatalogEntry | undefined {
    return this.entries.find((e) => e.planId === planId && e.interval === interval && e.current);
  }

  byProductId(productId: string): CatalogEntry | undefined {
    return this.entries.find((e) => e.productId === productId);
  }

  setCurrent(entry: Omit<CatalogEntry, 'current'>) {
    for (const e of this.entries) if (e.planId === entry.planId && e.interval === entry.interval) e.current = false;
    this.entries = this.entries.filter((e) => e.productId !== entry.productId);
    this.entries.push({ ...entry, current: true });
  }

  /** Problems that make checkout unsafe: missing products or prices that differ from config. */
  problems(plans: PlanCatalog): string[] {
    const out: string[] = [];
    for (const planId of PAID_PLAN_IDS) {
      for (const interval of BILLING_INTERVALS) {
        const expected = plans.plans[planId].prices[interval];
        const cur = this.current(planId, interval);
        if (!cur) out.push(`${planId}/${interval}: no Bachs product`);
        else if (toCents(cur.amount) !== expected.amountCents) out.push(`${planId}/${interval}: Bachs product ${cur.productId} is ${cur.amount}, config says ${expected.amount}`);
      }
    }
    return out;
  }
}

export interface SyncAction {
  planId: PaidPlanId;
  interval: BillingInterval;
  amount: string;
  action: 'ok' | 'adopt' | 'create' | 'replace';
  productId?: string;
  previousProductId?: string;
  note?: string;
}

const matches = (p: ProviderProduct, name: string, amount: string, interval: BillingInterval) =>
  p.name === name && toCents(p.amount) === toCents(amount) && p.currency === 'USD' && p.interval === interval && (p.frequency ?? 1) === 1 && p.status !== 'archived';

/**
 * Brings Bachs in line with config/plans.json. Dry run unless `apply` is true.
 * Never edits or archives existing products: changing a live price is a
 * business decision (existing subscribers), so old products are only reported.
 */
export async function syncCatalog(
  provider: BillingProvider,
  catalog: BillingCatalog,
  plans: PlanCatalog,
  opts: { apply: boolean; now?: () => Date },
): Promise<SyncAction[]> {
  const actions: SyncAction[] = [];
  const remote = await provider.listProducts();
  for (const planId of PAID_PLAN_IDS) {
    const plan = plans.plans[planId];
    for (const interval of BILLING_INTERVALS) {
      const price = plan.prices[interval];
      const name = productName(plan.name, interval);
      const cur = catalog.current(planId, interval);
      const curRemote = cur ? remote.find((p) => p.id === cur.productId) : undefined;
      if (cur && curRemote && toCents(cur.amount) === price.amountCents && toCents(curRemote.amount) === price.amountCents && curRemote.interval === interval) {
        actions.push({ planId, interval, amount: price.amount, action: 'ok', productId: cur.productId });
        continue;
      }
      // Re-use an identical product already in Bachs (e.g. the catalog file was lost) instead of duplicating it.
      const existing = remote.find((p) => matches(p, name, price.amount, interval) && p.id !== cur?.productId);
      const base = { planId, interval, amount: price.amount, ...(cur ? { previousProductId: cur.productId } : {}) };
      const note = cur
        ? `Price or product changed (${cur.amount} -> ${price.amount}). New checkouts use the new product; existing subscribers stay on ${cur.productId} until you migrate them.`
        : undefined;
      if (existing) {
        actions.push({ ...base, action: 'adopt', productId: existing.id, ...(note ? { note } : {}) });
        if (opts.apply) catalog.setCurrent({ productId: existing.id, planId, interval, amount: price.amount, currency: 'USD', name, createdAt: (opts.now?.() ?? new Date()).toISOString() });
        continue;
      }
      if (!opts.apply) {
        actions.push({ ...base, action: cur ? 'replace' : 'create', ...(note ? { note } : {}) });
        continue;
      }
      const created = await provider.createProduct(
        {
          name,
          description: `ClientHunt AI ${plan.name} plan, billed ${interval === 'month' ? 'monthly' : 'annually'}.`,
          amount: price.amount,
          currency: 'USD',
          interval,
        },
        `clienthunt-product-${planId}-${interval}-${price.amountCents}`,
      );
      if (toCents(created.amount) !== price.amountCents || created.interval !== interval) {
        throw new Error(`Bachs returned product ${created.id} with ${created.amount}/${created.interval}; expected ${price.amount}/${interval}`);
      }
      catalog.setCurrent({ productId: created.id, planId, interval, amount: price.amount, currency: 'USD', name, createdAt: (opts.now?.() ?? new Date()).toISOString() });
      actions.push({ ...base, action: cur ? 'replace' : 'create', productId: created.id, ...(note ? { note } : {}) });
    }
  }
  return actions;
}
