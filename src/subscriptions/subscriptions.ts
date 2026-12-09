import { AppError } from '../lib/errors.js';
import { CATALOG, getPlan, type BillingInterval, type Feature, type PlanCatalog, type PlanDefinition, type PlanId } from './plans.js';

/**
 * Local mirror of a user's subscription. Paid states are written only by the
 * billing service from verified Bachs webhooks / API reads, never by tools.
 */
export type SubscriptionStatus = 'active' | 'trialing' | 'past_due' | 'unpaid' | 'canceled' | 'expired';

export interface Subscription {
  userId: string;
  planId: PlanId;
  status: SubscriptionStatus;
  /** Monthly or annual billing. Free is treated as monthly. */
  interval: BillingInterval;
  /** Current billing period from the payment provider (calendar month for free). */
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  cancelAtPeriodEnd: boolean;
  canceledAt?: Date;
  /** Plan that takes effect when the current period ends (scheduled downgrade). */
  pendingPlanId?: PlanId;
  pendingInterval?: BillingInterval;
  billingProvider?: 'bachs';
  billingCustomerId?: string;
  billingSubscriptionId?: string;
  billingProductId?: string;
  /** created_at of the newest provider event applied, to ignore out-of-order deliveries. */
  lastBillingEventAt?: Date;
  updatedAt: Date;
}

export interface SubscriptionRepository {
  get(userId: string): Promise<Subscription | undefined>;
  findByBillingSubscriptionId(id: string): Promise<Subscription | undefined>;
  upsert(sub: Subscription): Promise<void>;
}

export class MemorySubscriptionRepository implements SubscriptionRepository {
  private readonly rows = new Map<string, Subscription>();
  async get(userId: string) {
    const row = this.rows.get(userId);
    return row ? { ...row } : undefined;
  }
  async findByBillingSubscriptionId(id: string) {
    for (const row of this.rows.values()) if (row.billingSubscriptionId === id) return { ...row };
    return undefined;
  }
  async upsert(sub: Subscription) {
    this.rows.set(sub.userId, { ...sub });
  }
}

export interface Entitlement {
  plan: PlanDefinition;
  subscription: Subscription;
  /** Window for monthly meters. For annual plans this is the current month inside the paid year. */
  periodStart: Date;
  periodEnd: Date;
  /** True when the user is on free because a paid plan lapsed. */
  downgradedFromLapsedPlan: boolean;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export function calendarMonth(now: Date) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { start, end };
}

function addMonths(d: Date, n: number) {
  const r = new Date(d);
  const day = r.getUTCDate();
  r.setUTCDate(1);
  r.setUTCMonth(r.getUTCMonth() + n);
  const last = new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0)).getUTCDate();
  r.setUTCDate(Math.min(day, last));
  return r;
}

/**
 * Monthly usage window inside a billing period. A monthly plan's window is the
 * period itself; an annual plan gets twelve monthly windows anchored on the
 * subscription start date, so allowances reset every month, not once a year.
 */
export function usageWindow(periodStart: Date, periodEnd: Date, now: Date): { start: Date; end: Date } {
  let start = periodStart;
  for (let i = 1; i <= 13; i++) {
    const next = addMonths(periodStart, i);
    if (now < next || next >= periodEnd) return { start, end: next < periodEnd ? next : periodEnd };
    start = next;
  }
  return { start, end: periodEnd };
}

/**
 * Resolves what a user may do right now, server-side, from stored subscription
 * state. Nothing the AI client sends can change the outcome.
 */
export class EntitlementService {
  constructor(
    private readonly repo: SubscriptionRepository,
    private readonly now: () => Date = () => new Date(),
    /** Informational plans page. Never a checkout link: directory rules forbid upsells inside the AI client. */
    private readonly plansInfoUrl?: string,
    private readonly catalog: PlanCatalog = CATALOG,
  ) {}

  async resolve(userId: string): Promise<Entitlement> {
    const now = this.now();
    let sub = await this.repo.get(userId);
    if (!sub) {
      const { start, end } = calendarMonth(now);
      sub = { userId, planId: 'free', status: 'active', interval: 'month', currentPeriodStart: start, currentPeriodEnd: end, cancelAtPeriodEnd: false, updatedAt: now };
      await this.repo.upsert(sub);
    }

    if (sub.planId === 'free') {
      if (now >= sub.currentPeriodEnd) {
        const { start, end } = calendarMonth(now);
        sub = { ...sub, currentPeriodStart: start, currentPeriodEnd: end, updatedAt: now };
        await this.repo.upsert(sub);
      }
      return this.entitlement(sub.planId, sub, sub.currentPeriodStart, sub.currentPeriodEnd, now, false);
    }

    const effective = this.effectivePaidPlan(sub, now);
    if (!effective) {
      const { start, end } = calendarMonth(now);
      return { plan: this.plan('free'), subscription: sub, periodStart: start, periodEnd: end, downgradedFromLapsedPlan: true };
    }
    return this.entitlement(effective, sub, sub.currentPeriodStart, sub.currentPeriodEnd, now, false);
  }

  private plan(id: PlanId) {
    return this.catalog.plans[id] ?? getPlan(id);
  }

  private entitlement(planId: PlanId, sub: Subscription, start: Date, end: Date, now: Date, lapsed: boolean): Entitlement {
    // While inside the renewal leeway (now past period end), keep counting in the last window.
    const w = usageWindow(start, end, now < end ? now : new Date(end.getTime() - 1));
    return { plan: this.plan(planId), subscription: sub, periodStart: w.start, periodEnd: w.end, downgradedFromLapsedPlan: lapsed };
  }

  /** The paid plan the user may use now, or null when paid access has ended. */
  private effectivePaidPlan(sub: Subscription, now: Date): PlanId | null {
    const end = sub.currentPeriodEnd.getTime();
    const t = now.getTime();
    // A scheduled downgrade takes over once the period it was scheduled for ends.
    const planAfterEnd = sub.pendingPlanId ?? sub.planId;
    switch (sub.status) {
      case 'active':
      case 'trialing':
        if (t < end) return sub.planId;
        // Renewal webhooks can lag; keep access briefly, already on the scheduled plan.
        if (!sub.cancelAtPeriodEnd && t < end + this.catalog.renewalLeewayHours * HOUR) return planAfterEnd === 'free' ? null : planAfterEnd;
        return null;
      case 'past_due':
        // Bachs is retrying the renewal; keep access for the grace period.
        return t < end + this.catalog.pastDueGraceDays * DAY ? sub.planId : null;
      case 'canceled':
        // Already paid for this period, including immediate cancellations (Bachs gives no automatic refund).
        return t < end ? sub.planId : null;
      case 'unpaid':
      case 'expired':
        return null;
    }
  }

  assertFeature(ent: Entitlement, feature: Feature): void {
    if (!ent.plan.features.has(feature)) {
      // Neutral wording on purpose: ChatGPT's directory rules allow explaining that a
      // feature needs a different plan, with an informational link, but not promoting upgrades.
      throw new AppError(
        'FEATURE_NOT_IN_PLAN',
        `This feature is not included in your current ClientHunt plan (${ent.plan.name}).`,
        { feature, currentPlan: ent.plan.id, ...(this.plansInfoUrl ? { plansInfoUrl: this.plansInfoUrl } : {}) },
      );
    }
  }
}
