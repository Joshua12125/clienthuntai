# ClientHunt AI — MCP server

ClientHunt AI helps freelancers find clients, research businesses, collect public business contacts, score opportunities and prepare outreach drafts, all from inside their AI assistant. This repository is the backend: a remote MCP server (Streamable HTTP) that any MCP-capable assistant can connect to. Claude is the first target, with ChatGPT and other MCP clients next.

There is no website, dashboard or frontend, by design.

## Status (Phase 3: storage, sign-in, hosting)

| Area | State |
|---|---|
| MCP server, Streamable HTTP, stateless | Working, tested |
| 16 product tools + `get_account_usage` + `delete_prospect` | Strict schemas; titles, all annotation hints, OAuth security schemes and invocation labels on every tool. Discovery tools are listed only when a provider is configured |
| Directory compliance | OAuth discovery (RFC 9728), 401 challenge, ChatGPT domain verification, commerce-neutral plan messages, personal-email minimisation, sanitised website text. See `submission/` |
| Sign-in (Supabase OAuth 2.1) | Sign-in, sign-up, password reset, consent and connected-apps pages served by the server (`/oauth/consent`, `/account`). Token checks tested with locally generated keys and the pages tested in a real browser against a mocked Supabase, **not yet against a live Supabase project** |
| Plans, prices, feature gates, monthly limits, storage caps | One config file (`config/plans.json`): Free $0, Pro $5/mo or $54/yr, Premium $15/mo or $162/yr. Enforced server-side |
| Billing (Bachs) | Recurring monthly/annual subscriptions: catalog sync, checkout, upgrade, scheduled downgrade, cancel, portal, signed webhooks, renewal and failed-payment sync. Tested against a local Bachs stand-in, **not yet against the Bachs sandbox** |
| Website research, pain points, public contacts | Working against local test sites; respects robots.txt; SSRF protected |
| Email checks | Syntax + MX lookup only (proves the domain takes mail, not the mailbox) |
| Business search | Foursquare Places and OpenStreetMap adapters (with attribution and Foursquare's ID-only storage rule). Tested against local stand-ins, **not yet with real keys**. See `docs/DATA_PROVIDERS.md` |
| Job search | Himalayas, Remote OK and Jobicy adapters (free, with required credits and links). Tested against local stand-ins, **not yet against the live boards** |
| Mailbox verification | Interface only. No provider integrated. Tools return `PROVIDER_NOT_CONFIGURED` and charge nothing |
| Storage | Postgres (Supabase) with row-level security so each user only reaches their own rows; migrations run on start; retention clean-up hourly. Tested on embedded Postgres and over the Postgres wire protocol, **not yet against a live Supabase database**. In-memory driver kept for development |
| Hosting | `Dockerfile` + `render.yaml` (Render, Frankfurt, always-on). See [docs/DEPLOY.md](docs/DEPLOY.md) |
| Background jobs | In-process queue. BullMQ/Redis is planned |

## Quick start

```bash
npm install
cp .env.example .env        # set DEV_AUTH_TOKENS to a long random token
npm run dev                 # http://127.0.0.1:3000/mcp
npm test                    # 158 tests
npm run billing:sync        # compare Bachs products with config/plans.json (add -- --apply to create)
npm run submission:check    # validate the directory submission package
npm run build && npm start  # compiled build
```

Call it with any MCP client using `Authorization: Bearer <your dev token>`. In production set `AUTH_MODE=jwt` with your issuer and JWKS URL.

## Layout

```
src/
  index.ts                 process entry, config, graceful shutdown
  config/env.ts            validated environment config (refuses unsafe production settings)
  http/app.ts              Express app: /mcp, /healthz, OAuth protected-resource metadata
  auth/verifiers.ts        JWT (JWKS) and dev token verifiers
  mcp/server.ts            McpServer factory and tool registry
  mcp/toolRunner.ts        the guarded path every tool call goes through
  mcp/tools/*.ts           tool definitions (schemas + handlers)
  subscriptions/           plan catalogue, subscription state, entitlement resolution
  usage/usage.ts           reserve/commit/release usage metering
  billing/                 billing provider contract + subscription sync
  services/                discovery, research, scoring, outreach, prospects
  providers/               provider contracts, registry, safe web fetcher, HTML analyser
  repositories/            per-user repositories (in-memory now)
  audit/                   audit log
tests/                     Vitest suites (real MCP client over HTTP)
scripts/gen-tool-docs.ts   regenerates docs/MCP_TOOLS.md
```

## Directory publication

`submission/` holds the Claude and ChatGPT compliance checklists, listing text, the ChatGPT plugin package, review test cases, reviewer-account and demo-video plans. `legal/` holds draft privacy policy, terms and support pages. ClientHunt is **not** listed in either directory yet.

## Docs

- [docs/DEPLOY.md](docs/DEPLOY.md): Supabase, Render, domain and first Claude connection, step by step
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): request flow, auth, enforcement, security
- [docs/MCP_TOOLS.md](docs/MCP_TOOLS.md): generated tool reference
- [docs/SUBSCRIPTIONS.md](docs/SUBSCRIPTIONS.md): prices, plans, limits and billing lifecycle
- [docs/DATA_PROVIDERS.md](docs/DATA_PROVIDERS.md): which data providers are allowed and why
- [docs/BILLING_RUNBOOK.md](docs/BILLING_RUNBOOK.md): Bachs setup, sandbox checklist, price changes
- [docs/DEVELOPMENT_ROADMAP.md](docs/DEVELOPMENT_ROADMAP.md): what is done and what comes next

## Ground rules the code enforces

- Every finding and contact carries the URL it came from.
- No tool returns invented data. Missing providers produce an explicit error.
- Nothing is ever sent. Outreach ends as a draft awaiting the user's review.
- Plan and usage checks happen on the server for every call.
- Users can only ever read their own records.
