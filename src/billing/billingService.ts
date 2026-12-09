import { createHash } from 'node:crypto';
import type { AuditLog } from '../audit/auditLog.js';
import { AppError, Errors } from '../lib/errors.js';
import type { Logger } from '../lib/logger.js';
import { CATALOG, isPaidPlan, toCents, type BillingInterval, type PaidPlanId, type PlanCatalog, type PlanId } from '../subscriptions/plans.js';
import { calendarMonth, type Subscription, type SubscriptionRepository, type SubscriptionStatus } from '../subscriptions/subscriptions.js';
import { parseSubscription } from './bachs.js';
import type { BillingProvider, ProviderSubscription, WebhookEvent } from './billingProvider.js';
import type { BillingCatalog } from './catalog.js';

/** Webhook event IDs already applied (Bachs delivers at least once). */
export interface ProcessedEventStore {
  has(id: string): Promise<boolean>;
  add(id: string): Promise<void>;
}

export class MemoryProcessedEventStore implements ProcessedEventStore {
  private readonly ids = new Set<string>();
  async has(id: string) {
    return this.ids.has(id);
  }
  async add(id: string) {
    this.ids.add(id);
    if (this.ids.size > 100_000) this.ids.delete(this.ids.values().next().value!);
  }
}

export interface BillingServiceOptions {
  successUrl?: string;
  cancelUrl?: string;
  now?: () => Date;
}

const USER_KEY = 'clienthunt_user_id';
const ACTIVE_PAID: SubscriptionStatus[] = ['active', 'trialing', 'past_due'];

function mapStatus(raw: string): SubscriptionStatus {
  switch (raw) {
    case 'active':
    case 'pending_update': // a staged change waiting for renewal; still paid and active
      return 'active';
    case 'trialing':
    case 'past_due':
    case 'unpaid':
    case 'canceled':
      return raw;
    case 'paused':
      return 'unpaid';
    default:
      return 'unpaid'; // unknown status: fail closed
  }
}

const shortHash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

/**
 * Subscription lifecycle with Bachs. Plan state changes only from verified
 * sources: signed webhooks, or the provider's own API responses.
 *
 * Rules:
 *  - checkout uses the current Bachs product for the plan and interval, and is refused if
 *    that product's price differs from config/plans.json;
 *  - a plan is granted only when the subscription's product maps to that plan AND its
 *    amount and currency equal the catalogue price for that product;
 *  - upgrades (higher rank, same interval) apply immediately, prorated and charged now;
 *  - downgrades keep the current plan until the paid period ends;
 *  - interval changes (monthly <-> annual) are staged by Bachs for the next renewal;
 *  - cancellation keeps access until the period ends;
 *  - failed renewals keep access for the configured grace period while Bachs retries.
 */
export class BillingService {
  private readonly now: () => Date;

  constructor(
    private readonly provider: BillingProvider,
    private readonly catalog: BillingCatalog | null,
    private readonly subs: SubscriptionRepository,
    private readonly events: ProcessedEventStore,
    private readonly audit: AuditLog,
    private readonly logger: Logger,
    private readonly opts: BillingServiceOptions = {},
    private readonly plans: PlanCatalog = CATALOG,
  ) {
    this.now = opts.now ?? (() => new Date());
  }

  /** Public plan list for an informational plans page. Prices come from config/plans.json. */
  publicPlans() {
    return Object.values(this.plans.plans)
      .sort((a, b) => a.rank - b.rank)
      .map((p) => ({
        id: p.id,
        name: p.name,
        currency: 'USD',
        monthly: { amount: p.prices.month.amount },
        annual: {
          amount: p.prices.year.amount,
          discountPercent: p.annualDiscountPercent,
          monthlyEquivalent: (p.prices.year.amountCents / 12 / 100).toFixed(2),
        },
        features: [...p.features],
        monthlyLimits: p.monthlyLimits,
        maxSavedProspects: p.maxSavedProspects,
      }));
  }

  private requireCatalog(): BillingCatalog {
    if (!this.catalog) throw new AppError('PROVIDER_NOT_CONFIGURED', 'Billing is not configured on this server yet, so paid plans cannot be purchased.', { capability: 'billing' });
    const problems = this.catalog.problems(this.plans);
    if (problems.length) {
      this.logger.error({ problems }, 'billing catalog out of sync with config/plans.json');
      throw new AppError('PROVIDER_NOT_CONFIGURED', 'Plan prices are being updated. Please try again shortly.', { capability: 'billing' });
    }
    return this.catalog;
  }

  private product(planId: PaidPlanId, interval: BillingInterval) {
    const entry = this.requireCatalog().current(planId, interval)!;
    return entry;
  }

  async getSubscription(userId: string) {
    const s = await this.subs.get(userId);
    return {
      planId: s?.planId ?? 'free',
      interval: s?.interval ?? 'month',
      status: s?.status ?? 'active',
      currentPeriodEnd: s && s.planId !== 'free' ? s.currentPeriodEnd.toISOString() : null,
      cancelAtPeriodEnd: s?.cancelAtPeriodEnd ?? false,
      pendingPlanId: s?.pendingPlanId ?? null,
      pendingInterval: s?.pendingInterval ?? null,
    };
  }

  async startCheckout(user: { userId: string; email?: string }, planId: string, interval: BillingInterval) {
    if (!isPaidPlan(planId)) throw Errors.validation('Choose a paid plan: pro or premium');
    const entry = this.product(planId, interval);
    const existing = await this.subs.get(user.userId);
    if (existing?.billingSubscriptionId && existing.planId !== 'free' && ACTIVE_PAID.includes(existing.status) && existing.currentPeriodEnd > this.now()) {
      throw new AppError('CONFLICT', 'You already have a paid subscription. Change your plan instead of starting a new checkout.', {
        currentPlan: existing.planId,
      });
    }
    const customer = existing?.billingCustomerId
      ? { customerId: existing.billingCustomerId }
      : user.email
        ? { email: user.email }
        : null;
    if (!customer) throw Errors.validation('An email address is needed to start checkout');
    if (!this.opts.successUrl || !this.opts.cancelUrl) throw new AppError('PROVIDER_NOT_CONFIGURED', 'Billing return pages are not configured.', { capability: 'billing' });

    // Same user + plan + interval within 10 minutes reuses one checkout (double clicks, retries).
    const bucket = Math.floor(this.now().getTime() / 600_000);
    const key = `chk-${shortHash(user.userId)}-${planId}-${interval}-${bucket}`;
    const session = await this.provider.createCheckoutSession({
      productId: entry.productId,
      customer,
      successUrl: this.opts.successUrl,
      cancelUrl: this.opts.cancelUrl,
      reference: key,
      metadata: { [USER_KEY]: user.userId, clienthunt_plan: planId, clienthunt_interval: interval },
      idempotencyKey: key,
    });
    await this.audit.record({ userId: user.userId, action: 'billing.checkout_started', outcome: 'success', meta: { plan: planId, interval, amount: entry.amount } });
    return { ...session, plan: planId, interval, amount: entry.amount, currency: 'USD' as const };
  }

  private async requirePaid(userId: string) {
    const sub = await this.subs.get(userId);
    if (!sub?.billingSubscriptionId || sub.planId === 'free' || !['active', 'trialing'].includes(sub.status) || sub.currentPeriodEnd <= this.now()) {
      throw new AppError('CONFLICT', 'There is no active paid subscription to change.');
    }
    return sub;
  }

  async changePlan(userId: string, target: string, targetInterval?: BillingInterval) {
    const sub = await this.requirePaid(userId);
    if (target === 'free') return this.cancel(userId, true);
    if (!isPaidPlan(target)) throw Errors.validation('Unknown plan');
    const interval = targetInterval ?? sub.interval;
    if (target === sub.planId && interval === sub.interval && !sub.pendingPlanId) throw Errors.validation('You are already on this plan');
    const entry = this.product(target, interval);
    const currentRank = this.plans.plans[sub.planId].rank;
    const targetRank = this.plans.plans[target].rank;

    let effective: 'now' | 'period_end';
    let proration: 'invoice_now' | 'none';
    if (interval !== sub.interval) {
      // Bachs stages billing-cycle changes until the next renewal.
      effective = 'period_end';
      proration = 'none';
    } else if (targetRank > currentRank) {
      effective = 'now';
      proration = 'invoice_now'; // charge the prorated difference now
    } else {
      effective = 'period_end';
      proration = 'none'; // keep what was paid for; the lower price applies from the next renewal
    }
    const updated = await this.provider.changeSubscriptionProduct(
      sub.billingSubscriptionId!,
      entry.productId,
      proration,
      `change-${shortHash(sub.billingSubscriptionId!)}-${target}-${interval}-${sub.currentPeriodEnd.getTime()}`,
    );
    // When the provider stages the change, it may keep reporting the old product until renewal.
    const staged = effective === 'period_end' && updated.productId !== entry.productId;
    await this.applyProviderSubscription(updated, this.now(), {
      source: 'api',
      ...(staged || interval !== sub.interval ? { scheduled: { planId: target, interval } } : {}),
    });
    await this.audit.record({ userId, action: 'billing.plan_change_requested', outcome: 'success', meta: { from: sub.planId, to: target, interval, effective } });
    return { plan: target, interval, effective, subscription: await this.getSubscription(userId) };
  }

  async cancel(userId: string, atPeriodEnd = true) {
    const sub = await this.requirePaid(userId);
    const updated = await this.provider.cancelSubscription(sub.billingSubscriptionId!, atPeriodEnd, 'Requested by user');
    await this.applyProviderSubscription(updated, this.now(), { source: 'api' });
    await this.audit.record({ userId, action: 'billing.cancel_requested', outcome: 'success', meta: { atPeriodEnd } });
    return { plan: 'free' as PlanId, effective: 'period_end' as const, subscription: await this.getSubscription(userId) };
  }

  async portal(userId: string) {
    const sub = await this.subs.get(userId);
    if (!sub?.billingCustomerId) throw new AppError('NOT_FOUND', 'No billing account yet. Start a subscription first.');
    return this.provider.createPortalSession(sub.billingCustomerId);
  }

  /** Verifies, de-duplicates and applies a Bachs webhook. Throws to make Bachs retry. */
  async handleWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): Promise<{ status: 'applied' | 'duplicate' | 'ignored'; type: string }> {
    const event = this.provider.verifyWebhook(rawBody, headers);
    if (await this.events.has(event.id)) return { status: 'duplicate', type: event.type };
    const status = await this.applyEvent(event);
    await this.events.add(event.id);
    return { status, type: event.type };
  }

  private async applyEvent(event: WebhookEvent): Promise<'applied' | 'ignored'> {
    switch (event.type) {
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
        // Each subscription event carries the full current subscription.
        return (await this.applyProviderSubscription(parseSubscription(event.data), event.createdAt, { source: 'webhook' })) ? 'applied' : 'ignored';
      case 'invoice.paid':
      case 'invoice.payment_failed':
      case 'collection.succeeded':
      case 'collection.failed':
      case 'checkout.completed': {
        // Payment events: re-read the subscription from Bachs, the source of truth.
        const subId = typeof event.data['subscription_id'] === 'string' ? event.data['subscription_id'] : undefined;
        if (!subId) return 'ignored';
        const fresh = await this.provider.getSubscription(subId);
        return (await this.applyProviderSubscription(fresh, event.createdAt, { source: 'webhook' })) ? 'applied' : 'ignored';
      }
      default:
        return 'ignored';
    }
  }

  /**
   * Mirrors a provider subscription onto the user's local subscription.
   * Returns false when the update is rejected or ignored.
   */
  async applyProviderSubscription(
    ps: ProviderSubscription,
    eventAt: Date,
    ctx: { source: 'webhook' | 'api'; scheduled?: { planId: PaidPlanId; interval: BillingInterval } },
  ): Promise<boolean> {
    const catalog = this.catalog;
    if (!catalog) return false;
    let local = await this.subs.findByBillingSubscriptionId(ps.id);
    const metaUser = ps.metadata[USER_KEY];
    if (!local && metaUser) local = await this.subs.get(metaUser);
    const userId = local?.userId ?? metaUser;
    if (!userId) {
      this.logger.warn({ subscriptionId: ps.id }, 'billing: subscription has no ClientHunt user');
      await this.audit.record({ userId: null, action: 'billing.unmatched_subscription', outcome: 'error', meta: { subscriptionId: ps.id } });
      return false;
    }
    // A different, still-current subscription owns this user: don't let an old one overwrite it.
    if (local?.billingSubscriptionId && local.billingSubscriptionId !== ps.id && ACTIVE_PAID.includes(local.status) && mapStatus(ps.status) === 'canceled') {
      return false;
    }
    // Ignore deliveries older than the last applied event (no ordering guarantee).
    if (ctx.source === 'webhook' && local?.lastBillingEventAt && local.billingSubscriptionId === ps.id && eventAt < local.lastBillingEventAt) {
      this.logger.info({ subscriptionId: ps.id }, 'billing: stale event ignored');
      return false;
    }

    const entry = ps.productId ? catalog.byProductId(ps.productId) : undefined;
    if (!entry) {
      await this.audit.record({ userId, action: 'billing.unknown_product', outcome: 'error', meta: { subscriptionId: ps.id, productId: ps.productId ?? null } });
      this.logger.error({ subscriptionId: ps.id, productId: ps.productId }, 'billing: subscription product is not in the catalog');
      return false;
    }
    // Price verification: the provider-reported recurring amount must equal the catalogue price.
    const quantity = ps.quantity ?? 1;
    if (ps.currency !== 'USD' || !ps.amount || toCents(ps.amount) !== toCents(entry.amount) * quantity || quantity !== 1) {
      await this.audit.record({
        userId,
        action: 'billing.price_mismatch',
        outcome: 'denied',
        meta: { subscriptionId: ps.id, productId: entry.productId, expected: entry.amount, got: ps.amount ?? null, currency: ps.currency ?? null },
      });
      this.logger.error({ subscriptionId: ps.id, expected: entry.amount, got: ps.amount }, 'billing: price mismatch, plan not granted');
      return false;
    }
    if (ps.interval && ps.interval !== entry.interval) {
      await this.audit.record({ userId, action: 'billing.interval_mismatch', outcome: 'denied', meta: { subscriptionId: ps.id } });
      return false;
    }
    if (!ps.currentPeriodStart || !ps.currentPeriodEnd) {
      this.logger.error({ subscriptionId: ps.id }, 'billing: subscription without a billing period');
      return false;
    }

    const status = mapStatus(ps.status);
    const now = this.now();
    const samePeriod =
      !!local && local.billingSubscriptionId === ps.id && local.currentPeriodEnd.getTime() === ps.currentPeriodEnd.getTime();
    const renewed = !!local && local.billingSubscriptionId === ps.id && ps.currentPeriodStart.getTime() >= local.currentPeriodEnd.getTime();

    let planId: PlanId = entry.planId;
    let interval: BillingInterval = entry.interval;
    let pendingPlanId: PlanId | undefined;
    let pendingInterval: BillingInterval | undefined;

    const localPaidActive = !!local && local.planId !== 'free' && ['active', 'trialing'].includes(local.status);
    if (samePeriod && localPaidActive && local && this.plans.plans[entry.planId].rank < this.plans.plans[local.planId].rank) {
      // Mid-period downgrade: the customer keeps the higher plan they paid for until renewal.
      planId = local.planId;
      interval = local.interval;
      pendingPlanId = entry.planId;
      pendingInterval = entry.interval;
    } else if (!renewed && local?.pendingPlanId && samePeriod && local.pendingPlanId !== 'free') {
      pendingPlanId = local.pendingPlanId;
      pendingInterval = local.pendingInterval ?? local.interval;
    }
    // Provider-staged change (e.g. monthly -> annual) or one we just requested.
    const stagedEntry = ps.pendingProductId ? catalog.byProductId(ps.pendingProductId) : undefined;
    if (stagedEntry) {
      pendingPlanId = stagedEntry.planId;
      pendingInterval = stagedEntry.interval;
    } else if (ctx.scheduled && !(ctx.scheduled.planId === planId && ctx.scheduled.interval === interval)) {
      pendingPlanId = ctx.scheduled.planId;
      pendingInterval = ctx.scheduled.interval;
    }

    const next: Subscription = {
      userId,
      planId,
      interval,
      status,
      currentPeriodStart: ps.currentPeriodStart,
      currentPeriodEnd: ps.currentPeriodEnd,
      cancelAtPeriodEnd: ps.cancelAtPeriodEnd,
      billingProvider: 'bachs',
      billingSubscriptionId: ps.id,
      billingProductId: entry.productId,
      lastBillingEventAt: ctx.source === 'webhook' ? eventAt : (local?.lastBillingEventAt ?? eventAt),
      updatedAt: now,
      ...(ps.customerId ? { billingCustomerId: ps.customerId } : local?.billingCustomerId ? { billingCustomerId: local.billingCustomerId } : {}),
      ...(ps.canceledAt ? { canceledAt: ps.canceledAt } : {}),
      ...(pendingPlanId ? { pendingPlanId } : {}),
      ...(pendingInterval ? { pendingInterval } : {}),
    };
    await this.subs.upsert(next);
    await this.audit.record({
      userId,
      action: 'billing.subscription_synced',
      outcome: 'success',
      meta: { plan: planId, interval, status, pendingPlan: pendingPlanId ?? null, cancelAtPeriodEnd: ps.cancelAtPeriodEnd, source: ctx.source },
    });
    return true;
  }

  /** Free fallback used in tests and support tooling. */
  static freeSubscription(userId: string, now: Date): Subscription {
    const { start, end } = calendarMonth(now);
    return { userId, planId: 'free', status: 'active', interval: 'month', currentPeriodStart: start, currentPeriodEnd: end, cancelAtPeriodEnd: false, updatedAt: now };
  }
}
