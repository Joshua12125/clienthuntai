import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { signBachsPayload } from '../src/billing/bachs.js';

/**
 * TEST DOUBLE of the Bachs REST API, implementing only the documented request and
 * response shapes ClientHunt uses. It records every request so tests can assert
 * exactly what was sent (prices, products, proration). Not a real integration test.
 */
export interface FakeProduct {
  id: string;
  name: string;
  price: { price_type: 'fixed'; amount: string; currency: string };
  billing_cycle: { interval: string; frequency: number };
  status: string;
}

export interface FakeSub {
  id: string;
  customer_id: string;
  product_id: string;
  status: string;
  currency: string;
  amount: string;
  billing_cycle: { interval: string; frequency: number };
  quantity: number;
  current_period_start: string;
  current_period_end: string;
  cancel_at_period_end: boolean;
  canceled_at: string | null;
  metadata: Record<string, string>;
}

export class FakeBachs {
  products: FakeProduct[] = [];
  subscriptions = new Map<string, FakeSub>();
  requests: { method: string; path: string; body: any; idempotencyKey?: string; auth?: string }[] = [];
  checkouts: { checkout_id: string; body: any }[] = [];
  failNext = false;
  private seq = 0;
  private server?: http.Server;
  url = '';

  constructor(public readonly webhookSecret = 'whsec_test_secret') {}

  async start() {
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      this.requests.push({
        method: req.method,
        path: req.originalUrl,
        body: req.body,
        ...(req.header('idempotency-key') ? { idempotencyKey: req.header('idempotency-key')! } : {}),
        ...(req.header('authorization') ? { auth: req.header('authorization')! } : {}),
      });
      if (this.failNext) {
        this.failNext = false;
        return res.status(500).json({ error: 'boom' });
      }
      next();
    });
    app.get('/v1/products', (_req, res) => res.json({ items: this.products, pagination: { has_more: false, next_cursor: null } }));
    app.get('/v1/products/:id', (req, res) => {
      const p = this.products.find((x) => x.id === req.params.id);
      return p ? res.json(p) : res.status(404).json({ error: 'not found' });
    });
    app.post('/v1/products', (req, res) => {
      const p: FakeProduct = { id: `prod_${++this.seq}`, name: req.body.name, price: req.body.price, billing_cycle: req.body.billing_cycle, status: 'active' };
      this.products.push(p);
      res.status(201).json(p);
    });
    app.post('/v1/checkout-sessions', (req, res) => {
      const checkout_id = `chk_${++this.seq}`;
      this.checkouts.push({ checkout_id, body: req.body });
      res.status(201).json({ checkout_id, checkout_url: `https://checkout.bachs.test/${checkout_id}`, status: 'open', expires_at: '2030-01-01T00:00:00Z' });
    });
    app.get('/v1/subscriptions/:id', (req, res) => {
      const s = this.subscriptions.get(req.params.id);
      return s ? res.json(s) : res.status(404).json({ error: 'not found' });
    });
    app.patch('/v1/subscriptions/:id', (req, res) => {
      const s = this.subscriptions.get(req.params.id);
      if (!s) return res.status(404).json({ error: 'not found' });
      const p = this.products.find((x) => x.id === req.body.product_id);
      if (!p) return res.status(400).json({ error: 'unknown product' });
      if (p.billing_cycle.interval !== s.billing_cycle.interval) {
        // Documented behaviour: a cycle change is staged until renewal.
        (s as any).pending_update = { product_id: p.id };
      } else {
        s.product_id = p.id;
        s.amount = p.price.amount;
      }
      res.json(s);
    });
    app.delete('/v1/subscriptions/:id', (req, res) => {
      const s = this.subscriptions.get(req.params.id);
      if (!s) return res.status(404).json({ error: 'not found' });
      if (req.body.cancel_at_period_end) s.cancel_at_period_end = true;
      else {
        s.status = 'canceled';
        s.canceled_at = new Date().toISOString();
      }
      res.json(s);
    });
    app.post('/v1/customers/:id/portal-sessions', (req, res) => res.json({ id: 'psn_1', url: `https://portal.bachs.test/${req.params.id}` }));
    this.server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop() {
    await new Promise<void>((r) => this.server?.close(() => r()));
  }

  /** Simulates a customer completing checkout: creates the subscription Bachs would create. */
  completeCheckout(checkoutId: string, opts: { start: Date; end: Date; customerId?: string }): FakeSub {
    const co = this.checkouts.find((c) => c.checkout_id === checkoutId)!;
    const productId = co.body.product_cart[0].product_id;
    const p = this.products.find((x) => x.id === productId)!;
    const sub: FakeSub = {
      id: `sub_${++this.seq}`,
      customer_id: opts.customerId ?? `cust_${this.seq}`,
      product_id: productId,
      status: 'active',
      currency: p.price.currency,
      amount: p.price.amount,
      billing_cycle: p.billing_cycle,
      quantity: 1,
      current_period_start: opts.start.toISOString(),
      current_period_end: opts.end.toISOString(),
      cancel_at_period_end: false,
      canceled_at: null,
      metadata: co.body.metadata,
    };
    this.subscriptions.set(sub.id, sub);
    return sub;
  }

  /** Builds a signed webhook delivery for a subscription event (webhook `data` shape). */
  webhook(type: string, sub: FakeSub | Record<string, unknown>, opts: { id?: string; createdAt?: Date; timestamp?: number; secret?: string } = {}) {
    const s = sub as FakeSub;
    const data = 'customer_id' in s && type.startsWith('customer.subscription')
      ? { ...s, subscription_id: s.id, id: undefined, customer: { customer_id: s.customer_id, email: 'x@y.test' } }
      : sub;
    const body = JSON.stringify({
      id: opts.id ?? `evt_${++this.seq}`,
      type,
      created_at: (opts.createdAt ?? new Date()).toISOString(),
      organization_id: 'acct_test',
      data,
    });
    const t = opts.timestamp ?? Math.floor(Date.now() / 1000);
    const sig = signBachsPayload(opts.secret ?? this.webhookSecret, t, body);
    return { body, headers: { 'X-Bachs-Signature-V2': `t=${t},v1=${sig}`, 'Content-Type': 'application/json' } };
  }
}
