# Subscriptions, prices and billing

## Where prices live

**`config/plans.json` is the only place prices, features and limits are set.** The server loads and validates it at startup (it refuses to start on an invalid file), the public price list (`GET /billing/plans`) is built from it, and Bachs products are synchronised from it. No price appears anywhere else in the code.

| Plan | Monthly | Annual (monthly × 12, less 10%) | Effective per month on annual |
|---|---|---|---|
| Free | $0 | — | — |
| Pro | $5.00 | $54.00 | $4.50 |
| Premium | $15.00 | $162.00 | $13.50 |

The annual discount is `annualDiscountPercent` (10) for every plan, and a plan can override it. Annual prices are computed in whole cents.

## Features and monthly limits

The current values (still subject to your approval) are in `config/plans.json`:

| | Free | Pro | Premium |
|---|---|---|---|
| Background opportunity search | | | ✓ |
| Deep research, contact discovery, contact verification | | ✓ | ✓ |
| searches / research runs | 10 / 5 | 150 / 100 | 500 / 400 |
| contact lookups / verifications | 0 / 0 | 100 / 250 | 400 / 1,000 |
| outreach drafts / exports | 5 / 2 | 200 / 20 | 1,000 / 100 |
| saved prospects | 25 | 1,000 | 10,000 |

**Annual plans still reset limits every month.** The usage window is the current month inside the paid year, anchored on the subscription start date.

Limits are enforced on the server for every tool call, keyed to the ClientHunt account. The same account signed in from Claude and from ChatGPT shares one allowance.

## Bachs integration

| Piece | File |
|---|---|
| REST client and webhook signature check | `src/billing/bachs.ts` |
| Plan ↔ Bachs product mapping and sync | `src/billing/catalog.ts`, `config/billing-catalog.<sandbox|production>.json` |
| Lifecycle rules | `src/billing/billingService.ts` |
| HTTP endpoints | `src/http/billingRoutes.ts` |
| Sync command | `npm run billing:sync [-- --apply]` |

Bachs has one price and one billing cycle per product, so there are four products: Pro Monthly, Pro Annual, Premium Monthly, Premium Annual.

**Prices are never edited in place.** When a price in `plans.json` changes, the sync creates a new product version and marks it current for new checkouts. The old product stays in the catalog file, so renewals of existing subscribers still map to the right plan. Moving existing subscribers to a new price is a separate business decision.

### Endpoints (not MCP tools)

ChatGPT's directory rules forbid selling subscriptions or linking to checkout inside ChatGPT. Purchases therefore happen on ClientHunt's own domain, using these endpoints. They need the same OAuth access token as `/mcp`.

| Endpoint | Purpose |
|---|---|
| `GET /billing/plans` | Public price list |
| `GET /billing/subscription` | Current plan, status, period end, scheduled change |
| `POST /billing/checkout` `{plan, interval}` | Hosted Bachs checkout link for the current product |
| `POST /billing/change-plan` `{plan, interval?}` | Upgrade, downgrade, or switch monthly/annual |
| `POST /billing/cancel` | Cancel at period end |
| `POST /billing/portal` | Bachs customer portal link |
| `POST /webhooks/bachs` | Signed Bachs events |

## Lifecycle rules

| Event | What happens |
|---|---|
| Checkout started | Nothing is granted. A redirect to the success page grants nothing either |
| Verified `customer.subscription.created` | The plan is granted **only if** the product is in the catalog and the subscription's amount and currency equal that product's price. Otherwise the event is rejected and audited |
| Upgrade (Pro → Premium, same cycle) | Bachs `proration_behavior: invoice_now`. Premium applies immediately and the prorated difference is charged now |
| Downgrade (Premium → Pro, same cycle) | Bachs `proration_behavior: none`. The user keeps Premium until the paid period ends; Pro applies at renewal |
| Monthly ↔ annual | Bachs stages it until the next renewal; recorded as a pending change |
| Cancel | `cancel_at_period_end: true`. Access continues to period end, then Free. An immediate cancellation from the Bachs portal also keeps access to period end, because Bachs gives no automatic refund |
| Renewal (`invoice.paid`) | The subscription is re-read from Bachs. The new period starts, usage windows reset, and scheduled downgrades apply |
| Failed payment (`invoice.payment_failed`, `past_due`) | Bachs retries. Paid access continues for `pastDueGraceDays` (7) after period end |
| Retries exhausted (`unpaid` or `canceled`) | Free |
| Renewal webhook late | Access continues for `renewalLeewayHours` (24) after period end |

Webhooks are verified with HMAC-SHA256 over `{timestamp}.{raw body}` (`X-Bachs-Signature-V2`) with a 5-minute tolerance. Two secrets are accepted during a rotation. Events are de-duplicated by id, and out-of-order subscription events are ignored. Payment events trigger a fresh read of the subscription from the Bachs API, which is the source of truth.

## Not yet verified against live Bachs

These parts follow the Bachs docs but have only been tested against a local stand-in:

- The full subscription object. Bachs' object reference page lists no fields, so the parser accepts both the webhook `data` shape and the API shape.
- The product-list pagination cursor parameter name.
- Whether `pending_update` appears on subscriptions after a cycle change.
- Whether customers can re-activate a cancellation. No resume endpoint is documented.

Run the sandbox checklist in `docs/BILLING_RUNBOOK.md` before going live.
