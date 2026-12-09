# Architecture (as built in Phase 2)

```
Claude / ChatGPT / other MCP client
        │  HTTPS, JSON-RPC (MCP Streamable HTTP), Authorization: Bearer <access token>
        ▼
Express app (src/http/app.ts)
  ├─ security headers, per-IP rate limit, Host header check
  ├─ GET /healthz
  ├─ GET /.well-known/oauth-protected-resource[/mcp]   (OAuth discovery for MCP clients)
  └─ POST /mcp ── requireBearerAuth(verifier) ── new McpServer + stateless transport per request
                                                    │
                                     tool call ─────▼
                         Tool runner (src/mcp/toolRunner.ts)
                           1. identify user from verified token
                           2. per-user rate limit
                           3. resolve entitlement (plan, period) from stored subscription
                           4. check plan feature
                           5. reserve usage units (atomic, limit-checked)
                           6. run handler → services → providers / repositories
                           7. commit usage on success, release on failure
                           8. audit log entry
                                                    │
        ┌───────────────────────────┬───────────────┴──────────────┬──────────────────────────┐
   Discovery service          Research / contacts /         Prospect, outreach,        Subscription, usage,
   (search providers)         verification services         scoring services           billing sync
        │                      (safe web fetcher, MX)              │                          │
        ▼                            ▼                             ▼                          ▼
   Provider interfaces         public websites               Repositories (per-user)    Subscription + usage
   (none integrated yet)                                      in-memory → Postgres       repositories
```

## Why stateless Streamable HTTP

Each POST creates a fresh `McpServer` and transport and holds no session in memory. Any replica can serve any request, deploys don't drop sessions, and horizontal scaling on Render or Railway needs no sticky sessions. The cost is a few milliseconds per request to register tools, which is negligible. GET and DELETE on `/mcp` return 405 because there are no server-initiated streams or sessions.

## Authentication

- MCP clients authenticate with OAuth 2.1 bearer tokens. The server is a **resource server** only: it verifies tokens, it does not issue them.
- `JwtTokenVerifier` validates signature (via the issuer's JWKS), issuer, audience and expiry, and maps `sub` to the ClientHunt user id. This is designed for Supabase Auth but works with any OIDC-compliant issuer.
- `/.well-known/oauth-protected-resource` advertises the authorization server so Claude and ChatGPT can run their OAuth flow. 401 responses include `WWW-Authenticate` with the metadata URL.
- `AUTH_MODE=dev` accepts fixed local tokens for development. Config validation refuses it in production.
- The tool runner re-checks for an authenticated user on every call (defence in depth).

**Open item:** which authorization server issues tokens to Claude/ChatGPT. Supabase Auth's OAuth server capability, or a small OAuth layer in front of Supabase, must support dynamic client registration and PKCE as MCP clients expect. This needs a decision and a live test (see roadmap).

## Subscription and usage enforcement

- Plans, features and limits live in one table (`src/subscriptions/plans.ts`).
- `EntitlementService` turns stored subscription state into the plan that applies *now*: lapsed, expired or out-of-grace paid plans fall back to Free.
- Usage uses **reserve → commit/release**: limits are checked atomically before work starts, so concurrent calls can't overshoot, and failed calls (robots block, provider down, bad input) are never charged. Background jobs that fail later are refunded.
- Nothing the AI client sends can change a permission: plan state comes only from the server's store, and inputs are strict (unknown fields like `plan` are rejected).

## Data isolation

Every repository method takes `userId` and only returns that user's rows. Tests confirm a second user cannot list, score or act on another user's prospect. The Postgres phase adds Row Level Security as a second guarantee.

## Website research safety

`SafeWebFetcher` only fetches public http(s) pages on ports 80/443. Every DNS answer and redirect hop is checked against private, loopback, link-local, CGNAT and metadata ranges (SSRF protection). Responses are capped in size and time. robots.txt is honored for the ClientHunt user agent; an unreachable robots.txt (5xx) is treated as "disallow all" per RFC 9309.

Contacts come only from the business's own pages. Personal-looking mailboxes are labelled `mailboxKind: named` so the user can decide whether using them is appropriate in their jurisdiction.

## Provider model

Each external capability is an interface in `src/providers/types.ts`. The registry sets unintegrated capabilities to `null`; their tools then return `PROVIDER_NOT_CONFIGURED` before any usage is reserved. Adding a vendor means writing one adapter and wiring it in `providers/registry.ts`, with no changes to tools or services.

## Outreach

`generate_outreach` runs in **host-composed** mode: the server returns a brief made only of stored, sourced findings plus writing rules, and the user's AI assistant writes the draft. This avoids a second LLM bill and keeps every claim traceable. A server-side LLM provider can be added behind the same tool later. Drafts are saved as `draft_pending_user_review`; no sending integration exists.

## Logging and errors

Structured JSON logs (pino) with secret redaction. Tool errors carry stable codes; unexpected errors become `INTERNAL_ERROR` with no internal detail. Every tool call writes an audit entry (user, action, outcome, error code, plan, units charged).
