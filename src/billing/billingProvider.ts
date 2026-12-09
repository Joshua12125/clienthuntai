import { AppError } from '../lib/errors.js';
import type { BillingInterval } from '../subscriptions/plans.js';

/**
 * Payment-provider contract. Bachs implements it today (billing/bachs.ts); a
 * different provider can be swapped in behind the same interface. Billing state
 * reaches ClientHunt only through signed webhooks and server-to-server API
 * reads, never through the AI client.
 */

export interface ProviderProduct {
  id: string;
  name: string;
  amount: string;
  currency: string;
  interval: BillingInterval | null;
  frequency: number | null;
  status: string;
}

export interface ProviderSubscription {
  id: string;
  customerId?: string;
  productId?: string;
  /** Raw provider status (active, trialing, past_due, unpaid, canceled, paused, pending_update…). */
  status: string;
  amount?: string;
  currency?: string;
  interval?: string;
  frequency?: number;
  quantity?: number;
  currentPeriodStart?: Date;
  currentPeriodEnd?: Date;
  cancelAtPeriodEnd: boolean;
  canceledAt?: Date;
  metadata: Record<string, string>;
  /** Product staged for the next renewal (billing-cycle changes), when the provider reports one. */
  pendingProductId?: string;
}

export interface WebhookEvent {
  id: string;
  type: string;
  createdAt: Date;
  data: Record<string, unknown>;
}

export interface CheckoutRequest {
  productId: string;
  customer: { customerId: string } | { email: string; name?: string };
  successUrl: string;
  cancelUrl: string;
  reference: string;
  metadata: Record<string, string>;
  idempotencyKey: string;
}

export type ProrationBehavior = 'invoice_now' | 'next_cycle' | 'none';

export interface BillingProvider {
  readonly name: string;
  readonly environment: 'sandbox' | 'production' | 'none';
  listProducts(): Promise<ProviderProduct[]>;
  getProduct(id: string): Promise<ProviderProduct>;
  createProduct(input: { name: string; description: string; amount: string; currency: string; interval: BillingInterval }, idempotencyKey: string): Promise<ProviderProduct>;
  createCheckoutSession(input: CheckoutRequest): Promise<{ checkoutId: string; checkoutUrl: string; expiresAt?: string }>;
  getSubscription(id: string): Promise<ProviderSubscription>;
  changeSubscriptionProduct(id: string, productId: string, proration: ProrationBehavior, idempotencyKey: string): Promise<ProviderSubscription>;
  cancelSubscription(id: string, atPeriodEnd: boolean, reason?: string): Promise<ProviderSubscription>;
  createPortalSession(customerId: string): Promise<{ url: string }>;
  /** Verifies the signature and timestamp, then parses the event. Throws on any failure. */
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): WebhookEvent;
}

export class NotConfiguredBillingProvider implements BillingProvider {
  readonly name = 'none';
  readonly environment = 'none' as const;
  private fail(): never {
    throw new AppError('PROVIDER_NOT_CONFIGURED', 'Billing is not configured on this server, so paid plans cannot be purchased yet.', {
      capability: 'billing',
    });
  }
  async listProducts(): Promise<ProviderProduct[]> {
    this.fail();
  }
  async getProduct(): Promise<ProviderProduct> {
    this.fail();
  }
  async createProduct(): Promise<ProviderProduct> {
    this.fail();
  }
  async createCheckoutSession(): Promise<{ checkoutId: string; checkoutUrl: string }> {
    this.fail();
  }
  async getSubscription(): Promise<ProviderSubscription> {
    this.fail();
  }
  async changeSubscriptionProduct(): Promise<ProviderSubscription> {
    this.fail();
  }
  async cancelSubscription(): Promise<ProviderSubscription> {
    this.fail();
  }
  async createPortalSession(): Promise<{ url: string }> {
    this.fail();
  }
  verifyWebhook(): WebhookEvent {
    this.fail();
  }
}
