# ChatGPT Directory (OpenAI plugins): compliance checklist

OpenAI now publishes ChatGPT apps as **plugins**. Submission: upload a ZIP at platform.openai.com/plugins, connect the MCP server, pass domain verification, add reviewer credentials, submit, then **Publish** after approval. Published plugins are searchable in the ChatGPT Directory. Reviews combine automated scans and manual checks; OpenAI also rescans live tools daily.

Sources (checked 9 Dec 2026):
- Submit plugins: https://developers.openai.com/plugins/deploy/submission
- MCP server review requirements: https://developers.openai.com/plugins/deploy/app-review
- Plugin guidelines: https://developers.openai.com/plugins/plugin-guidelines
- Authentication: https://developers.openai.com/plugins/build/auth
- Package format: https://developers.openai.com/plugins/build/plugins

Legend: ✅ done in code and tested · 🟡 prepared, needs your input or action · ❌ not done yet (blocker)

## Account and organisation

| Requirement | Status |
|---|---|
| Verified individual or business identity in OpenAI Platform; choose that **Developer identity** at upload (unverified names are rejected) | ❌ Your action |
| Owner, or a role with **Apps Management: Write** | ❌ Your action |
| Global data-residency project (EU-residency projects can't submit MCP plugins) | ❌ Your action |

## Package (ZIP)

| Requirement | Status | Where |
|---|---|---|
| Agent Plugins layout: `plugin.json` + `mcp.json` at root, icons in `assets/` | ✅ Built by `npm run submission:package` | `scripts/package-openai.ts` |
| Manifest limits (name, descriptions, displayName ≤30, shortDescription ≤30, capabilities, defaultPrompt ≤3×128, brand colour contrast) | ✅ Validated by script and tests | `scripts/check-submission.ts` |
| Icons square PNG 48–4096 px, ≤5 MiB | ✅ 512 px and 128 px placeholders; 🟡 final artwork | `assets/` |
| `privacyPolicyURL`, `termsOfServiceURL`, `websiteURL`, `supportURL` (HTTPS) | 🟡 Documents drafted; need live URLs | `openai/plugin.json` |
| Exactly one remote MCP server; OAuth settings in `mcp.json`; no API keys, fixed tokens or headers; no secrets in ZIP | ✅ Structure validated; ❌ real auth URLs after Decision D2 | `openai/mcp.json` |
| Exactly 5 positive and 3 negative test cases (`tools_triggered` as a string) | ✅ Written; positive cases verified against the demo site in tests | `plugin.json` → `review.test_cases` |
| `review.demo_recording_url` (video showing the test cases) | ❌ Record after deployment | `DEMO_VIDEO_SCRIPT.md` |
| `review.commerce: false` | ✅ | `plugin.json` |
| Category | 🟡 Choose in portal | `plugin.json` |

## MCP server

| Requirement | Status | Where |
|---|---|---|
| Public HTTPS domain; no local or test endpoints | ❌ Deploy | — |
| Domain verification: token as plain text at `/.well-known/openai-apps-challenge` | ✅ Set `OPENAI_APPS_CHALLENGE_TOKEN`; tested | `src/http/app.ts` |
| `readOnlyHint`, `destructiveHint`, `openWorldHint` set explicitly on every tool and matching behaviour | ✅ Tested; read-only only for tools that change nothing and use no allowance | `toolMetadata.ts` |
| Tool names unique, verb-like, no promotional terms; descriptions cover purpose, use, limitations, side effects | ✅ | same |
| Descriptions don't advertise pricing, plans, credits or upgrades | ✅ Tested | tests |
| Each tool works on its own; no generic executor | ✅ | — |
| Per-tool `_meta.securitySchemes` | ✅ `[{type: "oauth2", scopes: []}]` on every tool | `src/mcp/server.ts` |
| Auth challenge in tool results: `_meta["mcp/www_authenticate"]` with `error` and `error_description` | ✅ Tested | `toolRunner.ts` |
| Return only data the request needs; nothing undisclosed in the privacy policy (IDs, timestamps disclosed) | ✅ Personal emails omitted by default; 🟡 privacy policy discloses IDs/timestamps | `research.ts`, policy |
| Stable, no crashes; works on desktop and mobile, ChatGPT and Codex | ❌ Test after deployment | `TEST_PLAN.md` |
| Optional UI (Apps SDK components) | Not used. ClientHunt is tool-only, which plugins allow | — |

## OAuth (ChatGPT client)

| Requirement | Status |
|---|---|
| Protected resource metadata with `resource`, `authorization_servers` | ✅ Tested |
| Authorization server metadata with `issuer`, `authorization_endpoint`, `token_endpoint`, `code_challenge_methods_supported: ["S256"]`, `token_endpoint_auth_methods_supported` | ❌ Decision D2 |
| Client registration: CIMD (preferred), DCR, or a provided client | ❌ Decision D2 |
| Redirect URI from the portal's MCP page (`https://chatgpt.com/connector_platform_oauth_redirect` if your server meets RFC 9207 `iss`, otherwise `https://chatgpt.com/connector/oauth/{callback_id}`) | ❌ Configure after D2 |
| The `resource` parameter is copied into the token audience, and the server rejects other audiences | 🟡 Server checks `AUTH_AUDIENCE`; the authorization server must support it (D2) |
| Default OIDC scopes `openid email profile` enabled on the client | ❌ After D2 |

## Policy

| Rule | Status |
|---|---|
| No selling of digital products, subscriptions or credits inside ChatGPT; no showing plans or promoting upgrades | ✅ Messages say a feature isn't in the current plan and may link to an informational plans page (`PLANS_INFO_URL`), never checkout. 🟡 Paid plans must be sold on your own domain |
| Users may sign in to an existing paid account and use what it includes | ✅ Plans enforced on the server |
| No scraping or unofficial pass-through without authorisation; don't bypass access controls | 🟡 **Review risk** for website research (few public pages, robots.txt honoured, identified crawler). Business search uses licensed sources only: Foursquare (licence allows integration) and OpenStreetMap (open data), with attribution shown |
| Privacy policy covers data categories, purposes, recipients, retention, user controls | 🟡 Drafted; legal review |
| Data minimisation; no restricted data (cards, health, government IDs, credentials) | ✅ |
| No telemarketing / negative-option billing | ✅ No calling or sending; drafts only |
| Suitable for ages 13–17; not targeting under-13s | ✅ Business tool; terms require 18+ |
| Demo account with sample data, no MFA, no email/SMS codes or magic links | ❌ After auth and storage are live |
