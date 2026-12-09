import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/**
 * Plan catalogue. Prices, features and limits live ONLY in config/plans.json
 * (or the file named by PLANS_CONFIG_PATH). Everything else in the codebase
 * reads plans through this module, and the Bachs product catalogue is
 * synchronised from it (scripts/sync-billing-catalog.ts).
 */

export const PLAN_IDS = ['free', 'pro', 'premium'] as const;
export type PlanId = (typeof PLAN_IDS)[number];
export type PaidPlanId = Exclude<PlanId, 'free'>;
export const PAID_PLAN_IDS: readonly PaidPlanId[] = ['pro', 'premium'];

export const BILLING_INTERVALS = ['month', 'year'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

export const FEATURES = [
  'business_discovery',
  'job_discovery',
  'async_opportunity_search',
  'website_research',
  'deep_research',
  'pain_point_analysis',
  'contact_discovery',
  'contact_verification',
  'opportunity_scoring',
  'outreach_generation',
  'outreach_tracking',
  'prospect_management',
  'csv_export',
] as const;
export type Feature = (typeof FEATURES)[number];

/** Monthly metered usage units. Annual plans still reset these every month. */
export const USAGE_METERS = ['searches', 'research_runs', 'contact_lookups', 'contact_verifications', 'outreach_drafts', 'exports'] as const;
export type UsageMeter = (typeof USAGE_METERS)[number];

const Money = z.string().regex(/^\d{1,6}\.\d{2}$/, 'price must be a decimal string with two places, e.g. "5.00"');

const PlanSchema = z.object({
  name: z.string().min(1).max(40),
  rank: z.number().int().min(0),
  monthlyPrice: Money,
  /** Optional per-plan override of the catalogue-wide annual discount. */
  annualDiscountPercent: z.number().min(0).max(100).optional(),
  features: z.array(z.enum(FEATURES)),
  monthlyLimits: z.object(Object.fromEntries(USAGE_METERS.map((m) => [m, z.number().int().min(0)])) as Record<UsageMeter, z.ZodNumber>).strict(),
  maxSavedProspects: z.number().int().min(0),
  maxResultsPerSearch: z.number().int().min(1).max(100),
  maxExportRows: z.number().int().min(1),
});

const CatalogSchema = z
  .object({
    $comment: z.string().optional(),
    currency: z.literal('USD'),
    annualDiscountPercent: z.number().min(0).max(100),
    billing: z.object({
      /** Days after a failed renewal during which paid access continues while Bachs retries. */
      pastDueGraceDays: z.number().int().min(0).max(30),
      /** Hours of access kept after period end while waiting for the renewal webhook. */
      renewalLeewayHours: z.number().int().min(0).max(72),
    }),
    plans: z.object({ free: PlanSchema, pro: PlanSchema, premium: PlanSchema }).strict(),
  })
  .superRefine((c, ctx) => {
    if (c.plans.free.monthlyPrice !== '0.00') ctx.addIssue({ code: 'custom', path: ['plans', 'free', 'monthlyPrice'], message: 'free must cost 0.00' });
    for (const id of PAID_PLAN_IDS) {
      if (toCents(c.plans[id].monthlyPrice) <= 0) ctx.addIssue({ code: 'custom', path: ['plans', id, 'monthlyPrice'], message: 'paid plans need a price above 0' });
    }
    const ranks = PLAN_IDS.map((id) => c.plans[id].rank);
    if (new Set(ranks).size !== ranks.length) ctx.addIssue({ code: 'custom', path: ['plans'], message: 'plan ranks must be unique' });
    if (!(c.plans.free.rank < c.plans.pro.rank && c.plans.pro.rank < c.plans.premium.rank)) {
      ctx.addIssue({ code: 'custom', path: ['plans'], message: 'ranks must order free < pro < premium' });
    }
  });

export type PlanCatalogFile = z.infer<typeof CatalogSchema>;

export interface PlanPrice {
  /** Decimal string, e.g. "5.00". */
  amount: string;
  amountCents: number;
  currency: 'USD';
  interval: BillingInterval;
}

export interface PlanDefinition {
  id: PlanId;
  name: string;
  rank: number;
  features: ReadonlySet<Feature>;
  monthlyLimits: Readonly<Record<UsageMeter, number>>;
  /** Maximum prospects stored at any time (not monthly). */
  maxSavedProspects: number;
  maxResultsPerSearch: number;
  maxExportRows: number;
  prices: Readonly<Record<BillingInterval, PlanPrice>>;
  annualDiscountPercent: number;
}

export function toCents(amount: string): number {
  const [whole, frac = '00'] = amount.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0').slice(0, 2));
}

export function fromCents(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

/**
 * Annual price = monthly x 12 less the discount, rounded half-up to the cent.
 * Integer cents throughout, so $5.00 -> $54.00 and $15.00 -> $162.00 exactly.
 */
export function annualCents(monthlyCents: number, discountPercent: number): number {
  return Math.round((monthlyCents * 12 * (100 - discountPercent)) / 100);
}

export interface PlanCatalog {
  plans: Readonly<Record<PlanId, PlanDefinition>>;
  pastDueGraceDays: number;
  renewalLeewayHours: number;
}

export function buildCatalog(raw: unknown): PlanCatalog {
  const parsed = CatalogSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid plan configuration:\n  - ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n  - ')}`);
  }
  const c = parsed.data;
  const plans = {} as Record<PlanId, PlanDefinition>;
  for (const id of PLAN_IDS) {
    const p = c.plans[id];
    const monthly = toCents(p.monthlyPrice);
    const discount = p.annualDiscountPercent ?? c.annualDiscountPercent;
    const yearly = annualCents(monthly, discount);
    plans[id] = {
      id,
      name: p.name,
      rank: p.rank,
      features: new Set(p.features),
      monthlyLimits: { ...p.monthlyLimits },
      maxSavedProspects: p.maxSavedProspects,
      maxResultsPerSearch: p.maxResultsPerSearch,
      maxExportRows: p.maxExportRows,
      annualDiscountPercent: discount,
      prices: {
        month: { amount: fromCents(monthly), amountCents: monthly, currency: 'USD', interval: 'month' },
        year: { amount: fromCents(yearly), amountCents: yearly, currency: 'USD', interval: 'year' },
      },
    };
  }
  return { plans, pastDueGraceDays: c.billing.pastDueGraceDays, renewalLeewayHours: c.billing.renewalLeewayHours };
}

export const DEFAULT_PLANS_PATH = fileURLToPath(new URL('../../config/plans.json', import.meta.url));

export function loadCatalog(path = process.env['PLANS_CONFIG_PATH'] || DEFAULT_PLANS_PATH): PlanCatalog {
  return buildCatalog(JSON.parse(readFileSync(path, 'utf8')));
}

/** The active catalogue, loaded once at startup. Startup fails on an invalid file. */
export const CATALOG: PlanCatalog = loadCatalog();
export const PLANS: Readonly<Record<PlanId, PlanDefinition>> = CATALOG.plans;

export function getPlan(id: PlanId): PlanDefinition {
  return PLANS[id];
}

export function isPaidPlan(id: string): id is PaidPlanId {
  return (PAID_PLAN_IDS as readonly string[]).includes(id);
}
