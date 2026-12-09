import { randomUUID } from 'node:crypto';
import { AppError } from '../lib/errors.js';
import type { UsageMeter } from '../subscriptions/plans.js';
import type { Entitlement } from '../subscriptions/subscriptions.js';

/**
 * Usage is metered with a reserve -> commit/release pattern:
 *  1. reserve() atomically checks the limit and holds units before work starts,
 *     so concurrent calls cannot overshoot a limit.
 *  2. commit() makes the charge final after the work succeeded.
 *  3. release() returns the units when the work failed, so users are never
 *     billed for failed or unconfigured provider calls.
 * The Postgres implementation must do step 1 in one transaction with a row lock.
 */
export interface UsageReservation {
  id: string;
  userId: string;
  meter: UsageMeter;
  periodKey: string;
  units: number;
}

export interface UsageRepository {
  /** Atomically: if used + held + units <= limit, hold units and return a reservation. */
  reserve(input: Omit<UsageReservation, 'id'> & { limit: number }): Promise<UsageReservation | null>;
  commit(reservation: UsageReservation, toolName: string): Promise<void>;
  release(reservation: UsageReservation): Promise<void>;
  getUsed(userId: string, meter: UsageMeter, periodKey: string): Promise<number>;
  /** Returns committed units, e.g. when a queued job later fails. */
  refund(input: Omit<UsageReservation, 'id'> & { reason: string }): Promise<void>;
}

export interface UsageEvent {
  id: string;
  userId: string;
  meter: UsageMeter;
  periodKey: string;
  units: number;
  toolName: string;
  createdAt: Date;
}

export class MemoryUsageRepository implements UsageRepository {
  private readonly committed = new Map<string, number>();
  private readonly held = new Map<string, UsageReservation>();
  readonly events: UsageEvent[] = [];

  private key(userId: string, meter: UsageMeter, periodKey: string) {
    return `${userId}|${meter}|${periodKey}`;
  }

  private heldUnits(k: string) {
    let total = 0;
    for (const r of this.held.values()) if (this.key(r.userId, r.meter, r.periodKey) === k) total += r.units;
    return total;
  }

  async reserve(input: Omit<UsageReservation, 'id'> & { limit: number }) {
    // Single-threaded event loop: this block runs without interleaving.
    const k = this.key(input.userId, input.meter, input.periodKey);
    const used = (this.committed.get(k) ?? 0) + this.heldUnits(k);
    if (used + input.units > input.limit) return null;
    const r: UsageReservation = {
      id: randomUUID(),
      userId: input.userId,
      meter: input.meter,
      periodKey: input.periodKey,
      units: input.units,
    };
    this.held.set(r.id, r);
    return r;
  }

  async commit(reservation: UsageReservation, toolName: string) {
    const r = this.held.get(reservation.id);
    if (!r) return;
    this.held.delete(reservation.id);
    const k = this.key(r.userId, r.meter, r.periodKey);
    this.committed.set(k, (this.committed.get(k) ?? 0) + r.units);
    this.events.push({ ...r, id: randomUUID(), toolName, createdAt: new Date() });
  }

  async release(reservation: UsageReservation) {
    this.held.delete(reservation.id);
  }

  async getUsed(userId: string, meter: UsageMeter, periodKey: string) {
    return this.committed.get(this.key(userId, meter, periodKey)) ?? 0;
  }

  async refund(input: Omit<UsageReservation, 'id'> & { reason: string }) {
    const k = this.key(input.userId, input.meter, input.periodKey);
    this.committed.set(k, Math.max(0, (this.committed.get(k) ?? 0) - input.units));
    this.events.push({ ...input, id: randomUUID(), units: -input.units, toolName: `refund:${input.reason}`, createdAt: new Date() });
  }
}

export function periodKeyFor(ent: Entitlement): string {
  return ent.periodStart.toISOString().slice(0, 10);
}

export class UsageService {
  constructor(private readonly repo: UsageRepository) {}

  async reserve(ent: Entitlement, meter: UsageMeter, units: number): Promise<UsageReservation> {
    const limit = ent.plan.monthlyLimits[meter];
    const periodKey = periodKeyFor(ent);
    const r = await this.repo.reserve({ userId: ent.subscription.userId, meter, periodKey, units, limit });
    if (!r) {
      const used = await this.repo.getUsed(ent.subscription.userId, meter, periodKey);
      throw new AppError(
        'USAGE_LIMIT_REACHED',
        limit === 0
          ? `${meter.replace(/_/g, ' ')} are not included in your current ClientHunt plan (${ent.plan.name}).`
          : `Monthly ${meter.replace(/_/g, ' ')} limit reached (${used}/${limit}). It resets on ${ent.periodEnd.toISOString().slice(0, 10)}.`,
        { meter, used, limit, requested: units, resetsAt: ent.periodEnd.toISOString(), currentPlan: ent.plan.id },
      );
    }
    return r;
  }

  commit(r: UsageReservation, toolName: string) {
    return this.repo.commit(r, toolName);
  }

  release(r: UsageReservation) {
    return this.repo.release(r);
  }

  refund(r: UsageReservation, reason: string) {
    return this.repo.refund({ userId: r.userId, meter: r.meter, periodKey: r.periodKey, units: r.units, reason });
  }

  async summary(ent: Entitlement) {
    const periodKey = periodKeyFor(ent);
    const meters = Object.entries(ent.plan.monthlyLimits) as [UsageMeter, number][];
    const out: Record<string, { used: number; limit: number; remaining: number }> = {};
    for (const [meter, limit] of meters) {
      const used = await this.repo.getUsed(ent.subscription.userId, meter, periodKey);
      out[meter] = { used, limit, remaining: Math.max(0, limit - used) };
    }
    return out;
  }
}
