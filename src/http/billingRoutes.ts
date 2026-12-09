import express, { Router, type NextFunction, type Request, type Response } from 'express';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import type { Deps } from '../container.js';
import { isAppError } from '../lib/errors.js';
import { userFromAuthInfo } from '../auth/verifiers.js';

/**
 * Billing HTTP API. This is NOT exposed as MCP tools: ChatGPT's directory rules
 * forbid selling subscriptions or linking to checkout inside the AI client, so
 * purchases happen on ClientHunt's own domain. These endpoints serve that page
 * (and support tooling); they require the same OAuth access token as /mcp.
 *
 *   GET  /billing/plans          public price list from config/plans.json
 *   GET  /billing/subscription   current subscription           (auth)
 *   POST /billing/checkout       { plan, interval }             (auth)
 *   POST /billing/change-plan    { plan, interval? }            (auth)
 *   POST /billing/cancel         {}                             (auth)
 *   POST /billing/portal         {}                             (auth)
 *   POST /webhooks/bachs         signed Bachs events (raw body)
 */

const STATUS: Record<string, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PROVIDER_NOT_CONFIGURED: 503,
  PROVIDER_ERROR: 502,
};

function send(res: Response, err: unknown, deps: Deps) {
  if (isAppError(err)) {
    return res.status(STATUS[err.code] ?? 400).json({ error: { code: err.code, message: err.expose ? err.message : 'Request failed', ...(err.details && err.expose ? { details: err.details } : {}) } });
  }
  deps.logger.error({ err }, 'billing route failed');
  return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } });
}

const Interval = z.enum(['month', 'year']);
const CheckoutBody = z.object({ plan: z.enum(['pro', 'premium']), interval: Interval.default('month'), email: z.email().optional() }).strict();
const ChangeBody = z.object({ plan: z.enum(['free', 'pro', 'premium']), interval: Interval.optional() }).strict();
const CancelBody = z.object({ immediately: z.boolean().default(false) }).strict();

export function billingRouter(deps: Deps, auth: RequestHandler): Router {
  const router = Router();
  const svc = deps.billingService;
  const origins = new Set(deps.config.BILLING_ALLOWED_ORIGINS);

  router.use('/billing', (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin && origins.has(origin)) {
      res.set({ 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' });
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });

  router.get('/billing/plans', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=300').json({ plans: svc.publicPlans() });
  });

  const user = (req: Request) => {
    const u = userFromAuthInfo(req.auth);
    if (!u) throw new Error('auth middleware did not attach a user');
    return u;
  };
  const handle =
    (fn: (req: Request) => Promise<unknown>) =>
    async (req: Request, res: Response) => {
      try {
        res.json(await fn(req));
      } catch (e) {
        if (e instanceof z.ZodError) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') } });
        send(res, e, deps);
      }
    };

  const json = express.json({ limit: '16kb' });
  router.get('/billing/subscription', auth, handle(async (req) => svc.getSubscription(user(req).userId)));
  router.post('/billing/checkout', json, auth, handle(async (req) => {
    const body = CheckoutBody.parse(req.body ?? {});
    const u = user(req);
    // Prefer the verified email from the access token over anything in the body.
    const email = u.email ?? body.email;
    return svc.startCheckout({ userId: u.userId, ...(email ? { email } : {}) }, body.plan, body.interval);
  }));
  router.post('/billing/change-plan', json, auth, handle(async (req) => {
    const body = ChangeBody.parse(req.body ?? {});
    return svc.changePlan(user(req).userId, body.plan, body.interval);
  }));
  router.post('/billing/cancel', json, auth, handle(async (req) => {
    const body = CancelBody.parse(req.body ?? {});
    return svc.cancel(user(req).userId, !body.immediately);
  }));
  router.post('/billing/portal', json, auth, handle(async (req) => svc.portal(user(req).userId)));

  // Raw body: the signature covers the exact bytes Bachs sent.
  router.post('/webhooks/bachs', express.raw({ type: '*/*', limit: '1mb' }), async (req: Request, res: Response) => {
    try {
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
      const result = await svc.handleWebhook(body, req.headers);
      res.status(200).json({ received: true, ...result });
    } catch (e) {
      if (isAppError(e) && ['FORBIDDEN', 'VALIDATION_ERROR'].includes(e.code)) {
        await deps.audit.record({ userId: null, action: 'billing.webhook_rejected', outcome: 'denied', errorCode: e.code });
        return res.status(400).json({ error: { code: e.code } }); // 4xx: Bachs does not retry bad signatures
      }
      if (isAppError(e) && e.code === 'PROVIDER_NOT_CONFIGURED') return res.status(503).json({ error: { code: e.code } });
      deps.logger.error({ err: e }, 'webhook processing failed');
      res.status(500).json({ error: { code: 'INTERNAL_ERROR' } }); // 5xx: Bachs retries
    }
  });
  return router;
}
