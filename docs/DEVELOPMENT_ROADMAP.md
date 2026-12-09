# Development roadmap

## Phase 1: Foundation and architecture — done (separate session)

## Phase 2: MCP server — done

- TypeScript/Node 22 project, official MCP SDK 1.32.2, Streamable HTTP (stateless)
- Validated env config, structured logging, error codes, audit log, rate limits
- Bearer auth with JWT/JWKS verifier and dev tokens
- Plan catalogue, entitlements, reserve/commit usage metering, billing interfaces
- 16 product tools + `get_account_usage`, all with strict Zod input/output schemas
- Working without third-party vendors: website research, pain points, public contacts, MX checks, scoring, outreach briefs, drafts, tracking, prospects, CSV export
- 70 automated tests

## Phase 2b: Directory readiness — done

- Researched current Claude Connectors Directory and ChatGPT Directory (plugins) requirements; checklists in `submission/`
- Tool metadata reworked for both directories; per-tool OAuth security schemes; auth challenge metadata
- OAuth protected resource metadata, 401 challenge, ChatGPT domain verification route
- Commerce-neutral plan messages; personal emails omitted by default; website text sanitised
- `delete_prospect` tool; provider-gated tool listing
- Draft privacy policy, terms, support page and user guide; served as plain documents when enabled
- ChatGPT plugin manifest, test cases, Claude listing answers, placeholder icon, reviewer demo site, validation and packaging scripts

## Phase 2c: Pricing and Bachs billing — done (sandbox verification pending)

- Central `config/plans.json` with prices, features and limits; annual price = monthly × 12 less 10%
- Bachs REST integration: product catalog sync, checkout, upgrade, scheduled downgrade, monthly/annual switch, cancel, portal, signed webhooks, renewals and failed payments
- Billing HTTP endpoints for a billing page on your own domain (kept out of MCP tools for ChatGPT compliance)

## Phase 3: Persistence, sign-in and hosting — built (live checks pending)

- Done: Postgres schema (`supabase/migrations/`), row-level security on every table, server runs as a restricted role (no service-role key), Postgres repositories with atomic usage reservation, retention clean-up.
- Done: Supabase OAuth 2.1 sign-in, sign-up, password reset, consent and connected-apps pages served by the server.
- Done: Dockerfile, `render.yaml`, `docs/DEPLOY.md`.
- Pending live checks: create the Supabase project, deploy on Render, connect from Claude and ChatGPT, confirm the full connect flow.
- Still to build: business-removal suppression list and self-service account deletion (privacy-policy commitments).

## Phase 4: Providers

1. Pick a business search source (e.g. a places/maps API or a web search API) after reviewing price, terms and data rights; write its adapter and contract tests.
2. Pick a freelance job source that permits API access under its terms.
3. Optional mailbox-level email verification provider.
4. BullMQ + Redis for background searches and research batches.

## Phase 5: Billing and launch

1. Run the Bachs sandbox checklist (docs/BILLING_RUNBOOK.md), then go live; build the minimal billing page (plans, subscribe, manage) on your domain.
2. Usage emails/alerts, abuse monitoring, privacy policy and data deletion tool.
3. Claude connector submission; ChatGPT app/connector compatibility testing.

## Phase 6: Growth features

Server-side LLM drafting option, CRM exports, follow-up reminders, team accounts.
