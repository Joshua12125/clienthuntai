import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '../lib/errors.js';
import type { Logger } from '../lib/logger.js';
import type { BillingInterval } from '../subscriptions/plans.js';
import type {
  BillingProvider,
  CheckoutRequest,
  ProrationBehavior,
  ProviderProduct,
  ProviderSubscription,
  WebhookEvent,
} from './billingProvider.js';

/**
 * Bachs REST client (https://docs.bachs.io). Uses the documented REST API
 * directly rather than @bachs/sdk, because the SDK does not yet cover
 * subscription plan changes or product updates.
 *
 * Endpoints used:
 *   GET/POST  /v1/products                 product catalogue (one product per plan x billing cycle)
 *   GET       /v1/products/{id}
 *   POST      /v1/checkout-sessions        hosted checkout; a recurring product makes it a subscription checkout
 *   GET       /v1/subscriptions/{id}
 *   PATCH     /v1/subscriptions/{id}       change plan (product_id + proration_behavior)
 *   DELETE    /v1/subscriptions/{id}       cancel (cancel_at_period_end)
 *   POST      /v1/customers/{id}/portal-sessions
 * Webhooks: HMAC-SHA256 over "{timestamp}.{raw body}", header X-Bachs-Signature-V2 "t=…,v1=…".
 */

export const BACHS_SANDBOX_URL = 'https://sandbox-api.bachs.io';
export const BACHS_LIVE_URL = 'https://api.bachs.io';
export const WEBHOOK_TOLERANCE_SECONDS = 300;

export interface BachsOptions {
  apiKey: string;
  webhookSecrets: string[];
  baseUrl?: string;
  timeoutMs?: number;
  logger?: Logger;
  /** Injected clock for signature-timestamp checks in tests. */
  now?: () => number;
}

type Json = Record<string, unknown>;

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const date = (v: unknown) => {
  const s = str(v);
  if (!s) return undefined;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? undefined : d;
};

export function environmentForKey(apiKey: string): 'sandbox' | 'production' {
  if (apiKey.startsWith('sk_sandbox_')) return 'sandbox';
  if (apiKey.startsWith('sk_live_')) return 'production';
  throw new Error('BACHS_API_KEY must start with sk_sandbox_ or sk_live_');
}

export function parseProduct(raw: Json): ProviderProduct {
  const price = (raw['price'] ?? {}) as Json;
  const cycle = (raw['billing_cycle'] ?? null) as Json | null;
  const interval = str(cycle?.['interval']);
  return {
    id: String(raw['id'] ?? raw['product_id'] ?? ''),
    name: String(raw['name'] ?? ''),
    amount: String(price['amount'] ?? raw['amount'] ?? ''),
    currency: String(price['currency'] ?? raw['currency'] ?? ''),
    interval: interval === 'month' || interval === 'year' ? interval : null,
    frequency: typeof cycle?.['frequency'] === 'number' ? (cycle['frequency'] as number) : null,
    status: String(raw['status'] ?? 'active'),
  };
}

/** Accepts both the API subscription object and the webhook `data` shape (subscription_id, nested customer). */
export function parseSubscription(raw: Json): ProviderSubscription {
  const customer = (raw['customer'] ?? {}) as Json;
  const items = Array.isArray(raw['items']) ? (raw['items'] as Json[]) : [];
  const cycle = (raw['billing_cycle'] ?? {}) as Json;
  const pending = (raw['pending_update'] ?? null) as Json | null;
  const metadataRaw = (raw['metadata'] ?? {}) as Json;
  const metadata: Record<string, string> = {};
  for (const [k, v] of Object.entries(metadataRaw)) if (typeof v === 'string') metadata[k] = v;
  const id = str(raw['subscription_id']) ?? str(raw['id']);
  if (!id) throw new AppError('PROVIDER_ERROR', 'Subscription payload has no id');
  const productId = str(raw['product_id']) ?? str(items[0]?.['product_id']);
  const customerId = str(raw['customer_id']) ?? str(customer['customer_id']) ?? str(customer['id']);
  const amount = str(raw['amount']);
  const currency = str(raw['currency']);
  const interval = str(cycle['interval']);
  const currentPeriodStart = date(raw['current_period_start']);
  const currentPeriodEnd = date(raw['current_period_end']);
  const canceledAt = date(raw['canceled_at']);
  const pendingProductId = str(pending?.['product_id']);
  return {
    id,
    status: String(raw['status'] ?? 'unknown'),
    cancelAtPeriodEnd: raw['cancel_at_period_end'] === true,
    metadata,
    ...(customerId ? { customerId } : {}),
    ...(productId ? { productId } : {}),
    ...(amount ? { amount } : {}),
    ...(currency ? { currency } : {}),
    ...(interval ? { interval } : {}),
    ...(typeof cycle['frequency'] === 'number' ? { frequency: cycle['frequency'] as number } : {}),
    ...(typeof raw['quantity'] === 'number' ? { quantity: raw['quantity'] as number } : {}),
    ...(currentPeriodStart ? { currentPeriodStart } : {}),
    ...(currentPeriodEnd ? { currentPeriodEnd } : {}),
    ...(canceledAt ? { canceledAt } : {}),
    ...(pendingProductId ? { pendingProductId } : {}),
  };
}

function header(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const v = headers[name.toLowerCase()] ?? headers[name];
  return Array.isArray(v) ? v[0] : v;
}

const safeEqualHex = (a: string, b: string) => {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
};

export function signBachsPayload(secret: string, timestamp: number, rawBody: Buffer | string): string {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
}

export function verifyBachsSignature(
  rawBody: Buffer,
  headers: Record<string, string | string[] | undefined>,
  secrets: string[],
  nowSeconds: number,
  toleranceSeconds = WEBHOOK_TOLERANCE_SECONDS,
): void {
  let timestamp: number | undefined;
  let candidates: string[] = [];
  const v2 = header(headers, 'x-bachs-signature-v2');
  if (v2) {
    for (const part of v2.split(',')) {
      const [k, v] = part.trim().split('=');
      if (k === 't' && v) timestamp = Number(v);
      if (k === 'v1' && v) candidates.push(v);
    }
  } else {
    const ts = header(headers, 'x-bachs-timestamp');
    const sig = header(headers, 'x-bachs-signature');
    if (ts && sig) {
      timestamp = Number(ts);
      candidates = [sig];
    }
  }
  if (timestamp === undefined || !Number.isFinite(timestamp) || candidates.length === 0) {
    throw new AppError('FORBIDDEN', 'Missing webhook signature');
  }
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) throw new AppError('FORBIDDEN', 'Webhook timestamp outside tolerance');
  for (const secret of secrets) {
    const expected = signBachsPayload(secret, timestamp, rawBody);
    if (candidates.some((c) => safeEqualHex(c.toLowerCase(), expected))) return;
  }
  throw new AppError('FORBIDDEN', 'Invalid webhook signature');
}

export class BachsBillingProvider implements BillingProvider {
  readonly name = 'bachs';
  readonly environment: 'sandbox' | 'production';
  private readonly baseUrl: string;

  constructor(private readonly opts: BachsOptions) {
    this.environment = environmentForKey(opts.apiKey);
    this.baseUrl = (opts.baseUrl ?? (this.environment === 'sandbox' ? BACHS_SANDBOX_URL : BACHS_LIVE_URL)).replace(/\/$/, '');
  }

  private async request(method: string, path: string, body?: Json, idempotencyKey?: string): Promise<Json> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.opts.apiKey}`,
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15_000),
      });
    } catch (err) {
      this.opts.logger?.error({ err, method, path }, 'bachs request failed');
      throw new AppError('PROVIDER_ERROR', 'The payment provider could not be reached. Please try again.');
    }
    const text = await res.text();
    let json: Json = {};
    try {
      json = text ? (JSON.parse(text) as Json) : {};
    } catch {
      /* non-JSON error body */
    }
    if (!res.ok) {
      this.opts.logger?.error(
        { method, path, status: res.status, requestId: res.headers.get('x-request-id'), error: json['error'] ?? json['message'] },
        'bachs request rejected',
      );
      throw new AppError('PROVIDER_ERROR', 'The payment provider rejected the request.', { providerStatus: res.status });
    }
    return json;
  }

  async listProducts(): Promise<ProviderProduct[]> {
    const out: ProviderProduct[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const q = new URLSearchParams({ limit: '100', ...(cursor ? { cursor } : {}) });
      const res = await this.request('GET', `/v1/products?${q}`);
      for (const item of (res['items'] as Json[] | undefined) ?? []) out.push(parseProduct(item));
      const pagination = (res['pagination'] ?? {}) as Json;
      cursor = str(pagination['next_cursor']);
      if (pagination['has_more'] !== true || !cursor) break;
    }
    return out;
  }

  async getProduct(id: string) {
    return parseProduct(await this.request('GET', `/v1/products/${encodeURIComponent(id)}`));
  }

  async createProduct(input: { name: string; description: string; amount: string; currency: string; interval: BillingInterval }, idempotencyKey: string) {
    const res = await this.request(
      'POST',
      '/v1/products',
      {
        name: input.name,
        description: input.description,
        price: { price_type: 'fixed', amount: input.amount, currency: input.currency },
        billing_cycle: { interval: input.interval, frequency: 1 },
      },
      idempotencyKey,
    );
    return parseProduct(res);
  }

  async createCheckoutSession(input: CheckoutRequest) {
    const customer = 'customerId' in input.customer ? { customer_id: input.customer.customerId } : { email: input.customer.email, ...(input.customer.name ? { name: input.customer.name } : {}) };
    const res = await this.request(
      'POST',
      '/v1/checkout-sessions',
      {
        product_cart: [{ product_id: input.productId, quantity: 1 }],
        customer,
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        reference: input.reference,
        metadata: input.metadata,
        expires_in_minutes: 60,
      },
      input.idempotencyKey,
    );
    const checkoutUrl = str(res['checkout_url']);
    const checkoutId = str(res['checkout_id']) ?? str(res['id']);
    if (!checkoutUrl || !checkoutId) throw new AppError('PROVIDER_ERROR', 'The payment provider did not return a checkout link.');
    return { checkoutId, checkoutUrl, ...(str(res['expires_at']) ? { expiresAt: str(res['expires_at'])! } : {}) };
  }

  async getSubscription(id: string) {
    return parseSubscription(await this.request('GET', `/v1/subscriptions/${encodeURIComponent(id)}`));
  }

  async changeSubscriptionProduct(id: string, productId: string, proration: ProrationBehavior, idempotencyKey: string) {
    return parseSubscription(
      await this.request('PATCH', `/v1/subscriptions/${encodeURIComponent(id)}`, { product_id: productId, proration_behavior: proration }, idempotencyKey),
    );
  }

  async cancelSubscription(id: string, atPeriodEnd: boolean, reason?: string) {
    return parseSubscription(
      await this.request('DELETE', `/v1/subscriptions/${encodeURIComponent(id)}`, { cancel_at_period_end: atPeriodEnd, ...(reason ? { reason: reason.slice(0, 255) } : {}) }),
    );
  }

  async createPortalSession(customerId: string) {
    const res = await this.request('POST', `/v1/customers/${encodeURIComponent(customerId)}/portal-sessions`);
    const url = str(res['url']);
    if (!url) throw new AppError('PROVIDER_ERROR', 'The payment provider did not return a portal link.');
    return { url };
  }

  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): WebhookEvent {
    const nowSeconds = Math.floor((this.opts.now?.() ?? Date.now()) / 1000);
    verifyBachsSignature(rawBody, headers, this.opts.webhookSecrets, nowSeconds);
    let parsed: Json;
    try {
      parsed = JSON.parse(rawBody.toString('utf8')) as Json;
    } catch {
      throw new AppError('VALIDATION_ERROR', 'Webhook body is not JSON');
    }
    const id = str(parsed['id']);
    const type = str(parsed['type']);
    const createdAt = date(parsed['created_at']);
    if (!id || !type || !createdAt) throw new AppError('VALIDATION_ERROR', 'Webhook envelope is missing id, type or created_at');
    if (parsed['account']) throw new AppError('VALIDATION_ERROR', 'Connect-account events are not accepted');
    return { id, type, createdAt, data: (parsed['data'] ?? {}) as Json };
  }
}
