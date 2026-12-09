# Deploying ClientHunt AI

Stack: **GitHub** (code) → **Render** (runs the server) → **Supabase** (database + sign-in) → **Namecheap** (domain `clienthuntai.work`).

Budget: Render Starter about $7/month. Supabase Free works to start (it pauses after 7 days with no activity, so move to Pro at $25/month before directory review). Domain about $3 the first year.

Never paste keys into chat, GitHub or any file in the repo. They only go into the Render dashboard.

---

## No domain yet?

Start on Render's free address `https://clienthunt-ai.onrender.com` (the blueprint uses it by default). Everywhere this guide says `mcp.clienthuntai.work`, use `clienthunt-ai.onrender.com` instead. When you buy the domain, do section 3, then change `PUBLIC_MCP_URL`, `DOCS_URL` and `PLANS_INFO_URL` on Render and the Site URL and redirect URLs in Supabase.

If Render gives your service a different address (because the name is taken), use that address and update `PUBLIC_MCP_URL` and `ALLOWED_HOSTS` to match.

## 1. Supabase project

1. supabase.com → New project. Name `clienthunt-ai`, region **Frankfurt (eu-central-1)** to sit next to Render. Save the database password in a password manager.
2. **Database connection**: Connect (top bar) → **Session pooler** → copy the URI. It looks like
   `postgresql://postgres.<ref>:<password>@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`.
   Use the session pooler, not the direct connection: Render has no IPv6 and the direct host is IPv6 only.
   This is `DATABASE_URL`.
3. **API keys**: Project Settings → API. Copy the Project URL (`SUPABASE_URL`) and the **anon / publishable** key (`SUPABASE_ANON_KEY`). Do not copy the service-role key anywhere; the server does not need it.
4. **Signing keys**: Project Settings → JWT Keys → *Migrate to / create* an **asymmetric (ECC P-256 or RSA)** signing key and make it the current key. The server verifies tokens with the public JWKS and refuses HS256.
5. **Sign-in method**: Authentication → Sign In / Providers → Email enabled. Turn **Confirm email** on for real users.
6. **URL configuration**: Authentication → URL Configuration
   - Site URL: `https://mcp.clienthuntai.work`
   - Redirect URLs: add `https://mcp.clienthuntai.work/oauth/consent*` and `https://mcp.clienthuntai.work/account*`
7. **OAuth 2.1 server**: Authentication → OAuth Server
   - Enable the OAuth server.
   - Authorization path: `/oauth/consent`
   - Enable **dynamic client registration** (Claude and ChatGPT register themselves).
8. **Tables**: nothing to do by hand. The server creates its private `clienthunt` schema on first start (`RUN_MIGRATIONS_ON_START=true`). To run it yourself instead: `DATABASE_URL=... npm run build && npm run db:migrate`.
9. Optional hardening: `supabase/hooks/access_token_audience.sql` adds an `aud` claim. Run it in the SQL editor, enable it under Authentication → Hooks → Custom Access Token, then set `AUTH_AUDIENCE=https://mcp.clienthuntai.work/mcp` on Render.

## 2. Render service

1. render.com → sign in with GitHub → **New → Blueprint** → pick `clienthunt-ai`. Render reads `render.yaml`.
2. Fill the secret values it asks for:

| Variable | Value |
|---|---|
| `SUPABASE_URL` | `https://<ref>.supabase.co` |
| `SUPABASE_ANON_KEY` | anon/publishable key |
| `DATABASE_URL` | session pooler URI from step 1.2 |
| `SUPPORT_EMAIL` | e.g. `support@clienthuntai.work` |
| `BUSINESS_SEARCH_PROVIDERS` | `openstreetmap` (add `foursquare` once you have a key) |
| `OSM_CONTACT_EMAIL` | a real address you read (OSM policy) |
| `FOURSQUARE_API_KEY` | optional |
| `OPENAI_APPS_CHALLENGE_TOKEN` | later, from the OpenAI dashboard |

3. Deploy. When it is live, open `https://clienthunt-ai.onrender.com/healthz`. You should see `"status":"ok"` and `"database":"ok"`.

Billing (Bachs) stays off until you have sandbox keys: add `BILLING_PROVIDER=bachs`, `BACHS_API_KEY`, `BACHS_WEBHOOK_SECRETS` and run `npm run billing:sync` as described in `docs/BILLING_RUNBOOK.md`.

## 3. Domain (Namecheap → Render)

1. Render → the service → Settings → Custom Domains → add `mcp.clienthuntai.work` (and `clienthuntai.work` if you want the legal pages on the bare domain).
2. Namecheap → Domain List → `clienthuntai.work` → Manage → **Advanced DNS** → add:

| Type | Host | Value |
|---|---|---|
| CNAME | `mcp` | `clienthunt-ai.onrender.com.` |
| A | `@` | the IP Render shows for the root domain (currently `216.24.57.1`, check Render) |

3. Remove Namecheap's default parking CNAME/URL redirect on `@` and `www`.
4. Wait for Render to show **Verified** and issue the certificate (minutes to a few hours).

## 4. Check it end to end

1. `https://mcp.clienthuntai.work/healthz` → ok.
2. `https://mcp.clienthuntai.work/.well-known/oauth-protected-resource/mcp` → lists the Supabase issuer.
3. `https://mcp.clienthuntai.work/privacy`, `/terms`, `/support` load.
4. In Claude: Settings → Connectors → **Add custom connector** → URL `https://mcp.clienthuntai.work/mcp`. You are sent to the ClientHunt sign-in page, create an account, approve, and the tools appear.
5. Ask Claude: *"Find bakeries in Lagos with weak websites"*. A real result with source links means everything is wired.
6. `https://mcp.clienthuntai.work/account` lists Claude under connected apps; revoke works.

## 5. Updating

Push to `main` on GitHub → Render redeploys automatically. Migrations run on start and are safe to repeat.

## Troubleshooting

- **healthz says database error**: wrong `DATABASE_URL`, or you used the direct (IPv6) host. Use the session pooler.
- **403 Invalid Host**: add the hostname to `ALLOWED_HOSTS`.
- **Sign-in page says Supabase not configured**: `SERVE_CONSENT_PAGE=true` needs `SUPABASE_URL` and `SUPABASE_ANON_KEY`.
- **401 after approving in Claude**: the Supabase project is still on HS256 keys. Do step 1.4.
- **Supabase project paused**: free projects pause after a week idle. Restore it in the dashboard or upgrade.
