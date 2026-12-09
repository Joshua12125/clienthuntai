# Billing runbook (Bachs)

## One-time setup (sandbox first)

1. Create a Bachs account and complete verification. Subscriptions require a business Bachs supports; check docs.bachs.io/for-you/supported-businesses.
2. Create a sandbox API key (`sk_sandbox_…`).
3. Set the environment:
   ```
   BILLING_PROVIDER=bachs
   BACHS_API_KEY=sk_sandbox_...
   BILLING_SUCCESS_URL=https://<your-domain>/billing/success
   BILLING_CANCEL_URL=https://<your-domain>/billing/cancel
   ```
4. Create the products: `npm run billing:sync` (dry run), then `npm run billing:sync -- --apply`. Commit the generated `config/billing-catalog.sandbox.json`.
5. In the Bachs developer portal, add a webhook endpoint `https://<mcp-domain>/webhooks/bachs` subscribed to at least: `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`, `checkout.completed`. Put its signing secret in `BACHS_WEBHOOK_SECRETS`.
6. Configure the Bachs customer portal: allow cancellation and plan changes between the four ClientHunt products, and set its return URL.

## Sandbox acceptance checklist

Complete each step with sandbox cards and check the result with `GET /billing/subscription` and the MCP tool `get_account_usage`.

- [ ] Checkout Pro monthly ($5.00) → plan becomes Pro after the webhook, not before
- [ ] Checkout Premium annual ($162.00) → Premium, interval year, limits reset monthly
- [ ] Upgrade Pro → Premium → Premium immediately; a prorated charge appears in Bachs
- [ ] Downgrade Premium → Pro → stays Premium until period end; Pro after renewal
- [ ] Switch monthly → annual → staged until renewal
- [ ] Cancel at period end → keeps plan, then Free after the period
- [ ] Failed renewal (sandbox failing card) → `past_due`, plan kept during grace, Free after retries end
- [ ] Recovery payment from the Bachs email link → plan restored
- [ ] Replay a webhook from the Bachs dashboard → reported as duplicate, no change
- [ ] Rotate the webhook secret → both secrets accepted for 24 h
- [ ] Compare one real subscription object with `parseSubscription` and note any field differences

## Going live

1. Create a live key (`sk_live_…`). It is refused unless `NODE_ENV=production`.
2. Run `npm run billing:sync -- --apply` with the live key to create live products and `config/billing-catalog.production.json`.
3. Create the live webhook endpoint and secret.
4. Do a $5 live purchase with your own card, then cancel it.

## Changing a price

1. Edit `config/plans.json` (for example, Pro `"monthlyPrice": "6.00"`). The annual price follows automatically.
2. Run `npm run billing:sync` and review it, then `npm run billing:sync -- --apply`.
3. Deploy. Checkout stays disabled (HTTP 503) between the config change and the sync, so customers can never be charged an old price by mistake.
4. Existing subscribers stay on their old product until you decide to migrate them. Archive old products in the Bachs dashboard once nobody uses them.
