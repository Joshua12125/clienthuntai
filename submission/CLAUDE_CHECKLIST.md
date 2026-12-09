# Claude Connectors Directory: compliance checklist

Submission route: developer portal at claude.ai/directory/manage → **Submit new** → **MCP connector** (any paid Claude plan; on Team/Enterprise an owner submits). After an automatic policy scan, listings appear as **Community** by default; Anthropic may later escalate to **Verified** review, where a reviewer tests every tool. Escalations: mcp-review@anthropic.com.

Sources (checked 9 Dec 2026):
- Submit a connector: https://claude.com/docs/connectors/building/submission
- Review criteria: https://claude.com/docs/connectors/building/review-criteria
- Authentication: https://claude.com/docs/connectors/building/authentication
- Software Directory Policy: https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy
- Software Directory Terms: https://support.claude.com/en/articles/13145338-anthropic-software-directory-terms

Legend: ✅ done in code and tested · 🟡 prepared, needs your input or action · ❌ not done yet (blocker)

## Server and transport

| Requirement | Status | Where |
|---|---|---|
| Remote server reachable over public HTTPS with a certificate from a recognised CA | ❌ Not deployed yet (Render/Railway + custom domain) | Roadmap Phase 3 |
| Streamable HTTP transport | ✅ Stateless Streamable HTTP on `/mcp` | `src/http/app.ts` |
| MCP server domain matches your service (API ownership) | 🟡 Use a ClientHunt domain, e.g. `mcp.<your-domain>` | Decision D1 |
| Server calls first-party APIs or legitimately proxied ones | ✅ Own crawler; Foursquare (licence allows integration and display) and OpenStreetMap (open data). Exa, Firecrawl and Apollo are not used without written permission | `docs/DATA_PROVIDERS.md` |
| Not an unsupported use case (moves money, AI media generation, advertising) | ✅ None apply | — |

## Tools

| Requirement | Status | Where |
|---|---|---|
| Every tool has a `title` and `readOnlyHint`/`destructiveHint` | ✅ All tools set title and all four hints explicitly; tested | `src/mcp/toolMetadata.ts`, `tests/directory-compliance.test.ts` |
| Tool names ≤ 64 characters | ✅ Tested | same |
| Separate read and write tools; no catch-all request tool | ✅ One operation per tool | `src/mcp/tools/` |
| Narrow, accurate descriptions that match behaviour | ✅ Descriptions state purpose, side effects and limits | `toolMetadata.ts` |
| No prompt-injection patterns (no steering to other software, no hidden or encoded text, no promotion) | ✅ Tested for invisible characters and plan/promo terms. Website text is sanitised before reaching the model | `analyzer.ts` `cleanText`, tests |
| Every listed tool succeeds with valid parameters | ✅ Tools whose data provider isn't configured are **not listed**, so reviewers never meet a tool that can only fail | `availableTools()` in `src/mcp/server.ts` |
| Actionable errors, not generic ones | ✅ Stable error codes with plain messages | `src/lib/errors.ts` |
| Token-frugal responses | ✅ Paged lists, capped results, summary vs `include_details` | tools |
| Don't query Claude's memory, chat history or files; collect only needed conversation data | ✅ Only tool inputs are received; nothing else is requested | — |

## Authentication (OAuth 2.0)

| Requirement | Status | Where |
|---|---|---|
| Unauthenticated call → `401` with `WWW-Authenticate: Bearer resource_metadata="…"` | ✅ Tested | `src/http/app.ts` |
| Protected resource metadata: `resource` equals the MCP URL exactly; one issuer in `authorization_servers` | ✅ Tested at both well-known paths, with CORS | same |
| Authorization server with RFC 8414/OIDC discovery, PKCE `S256`, DCR **or** CIMD | ❌ Not chosen yet (Decision D2) | — |
| Redirect URIs allowed: `https://claude.ai/api/mcp/auth_callback` and loopback `http://localhost/callback`, `http://127.0.0.1/callback` on any port (Claude Code) | ❌ Configure in the chosen authorization server | — |
| Token endpoint accepts `application/x-www-form-urlencoded`; responds within 10 s (30 s refresh); `invalid_grant` on bad refresh tokens; refresh-token rotation for public clients | ❌ Property of the chosen authorization server; verify after setup | — |
| Consent screen shows the redirect URI host | ❌ Part of the sign-in/consent page (Decision D3) | — |
| Server verifies token signature, issuer, audience, expiry on every request | ✅ `JwtTokenVerifier`; tested with real signed JWTs | `src/auth/verifiers.ts` |
| Prefer CIMD or Anthropic-held credentials over DCR for high directory traffic | 🟡 Recommended; depends on D2 | — |

## Listing materials (portal steps 3–9)

| Item | Status | Where |
|---|---|---|
| Name ≤100, one-liner ≤200, description ≤2,000, 1–5 categories, slug | ✅ Drafted and length-checked; 🟡 choose categories in portal | `claude/listing.json` |
| Documentation URL | 🟡 Written (`docs/USER_GUIDE.md`); served at `/docs` when `SERVE_LEGAL_PAGES=true`; needs live HTTPS URL | `src/http/publicDocs.ts` |
| Privacy policy URL covering collection, use, storage, sharing, retention, contact | 🟡 Drafted; needs your details and legal review | `legal/PRIVACY_POLICY.md` |
| Support contact | 🟡 Drafted; needs real addresses | `legal/SUPPORT.md` |
| Icon | 🟡 Original placeholder icon (512 px PNG + SVG); replace with final brand art | `assets/` |
| Carousel screenshots | Not required: ClientHunt is not an MCP App (no interactive UI) | — |
| Use cases, prerequisites, read/write | ✅ Drafted | `claude/listing.json` |
| Data handling answers | ✅ Drafted (own API; no health data; no sponsored content) | same |
| Test account (fully populated, no MFA) + access steps | ❌ Needs live auth + storage; plan written | `REVIEWER_ACCOUNT.md` |
| ≥3 working example prompts | ✅ 4 prompts, verified against the demo site in tests | `TEST_PLAN.md` |
| Tested every tool via MCP Inspector and as a custom connector in Claude | ❌ After deployment | `TEST_PLAN.md` |
| Seven compliance acknowledgements | 🟡 Reviewed below | — |

## Compliance acknowledgements (portal step 9)

| Acknowledgement | ClientHunt position |
|---|---|
| Directory guidelines | Complies with the items above once blockers are cleared |
| First-party API usage | Own crawler; any data vendor must allow proxying |
| Financial transactions | None. Plans are bought outside Claude |
| AI media generation | None |
| Prompt injection | No hidden instructions; third-party web text sanitised and labelled untrusted |
| Conversation data collection | Only tool inputs; no history, memory or files |
| Public documentation | User guide published by launch |

## Policy commitments that must be true before publishing

The privacy policy promises these; they are **not implemented yet**: retention clean-up jobs (searches 90 days, logs 30 days, audit 12 months), a suppression list so a business that asks to be removed is never collected again, and account deletion on request.
