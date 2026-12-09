import { z } from 'zod';

/**
 * All runtime configuration comes from environment variables and is validated
 * once at startup. Secrets are never logged; see lib/logger.ts redaction paths.
 */

const boolFromEnv = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

const csv = z
  .string()
  .optional()
  .transform((v) =>
    (v ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().default('127.0.0.1'),
    PORT: z.coerce.number().int().min(0).max(65535).default(3000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

    /** Public URL of the MCP endpoint, e.g. https://mcp.clienthunt.ai/mcp. Used for OAuth resource metadata. */
    PUBLIC_MCP_URL: z.url().optional(),
    /** Hostnames accepted in the Host header (DNS rebinding protection). */
    ALLOWED_HOSTS: csv,

    /** jwt = verify OAuth/JWT access tokens against a JWKS. dev = static tokens for local development only. */
    AUTH_MODE: z.enum(['jwt', 'dev']).default('jwt'),
    AUTH_ISSUER: z.url().optional(),
    AUTH_AUDIENCE: z.string().optional(),
    AUTH_JWKS_URL: z.url().optional(),
    /** Authorization server metadata URL advertised to MCP clients (OAuth 2.1 discovery). */
    AUTH_AUTHORIZATION_SERVER_URL: z.url().optional(),
    /** Scopes advertised in protected resource metadata (RFC 9728). */
    AUTH_SCOPES_SUPPORTED: csv,
    /** Scopes every token must carry. Empty when the authorization server only issues standard OIDC scopes. */
    AUTH_REQUIRED_SCOPES: csv,
    /** dev mode only: "token:userId:plan" entries, comma separated. */
    DEV_AUTH_TOKENS: csv,

    /** Directory publication. */
    /** Token served at /.well-known/openai-apps-challenge for ChatGPT domain verification. */
    OPENAI_APPS_CHALLENGE_TOKEN: z.string().regex(/^[A-Za-z0-9._~-]{8,512}$/).optional(),
    /** Informational page about plans. Must not be a checkout page (OpenAI commerce rules). */
    PLANS_INFO_URL: z.url().optional(),
    /** Public documentation URL shown in error messages and metadata. */
    DOCS_URL: z.url().optional(),
    SUPPORT_EMAIL: z.email().optional(),
    /** List tools even when their provider is missing (they then return PROVIDER_NOT_CONFIGURED). Development only. */
    EXPOSE_UNCONFIGURED_TOOLS: boolFromEnv,
    /** Serve privacy policy, terms and support pages from this server (plain documents, no web app). */
    SERVE_LEGAL_PAGES: boolFromEnv,

    /** memory = development/tests only (lost on restart). postgres = Supabase Postgres. */
    STORAGE_DRIVER: z.enum(['memory', 'postgres']).default('memory'),
    /** Supabase "Session pooler" connection string (works over IPv4, e.g. from Render). */
    DATABASE_URL: z.string().optional(),
    DATABASE_SSL: z.enum(['true', 'false', '1', '0']).default('true').transform((v) => v === 'true' || v === '1'),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
    /** Apply pending migrations when the server starts. */
    RUN_MIGRATIONS_ON_START: boolFromEnv,
    /** Serve the sign-in and consent page used by Supabase's OAuth 2.1 server at /oauth/consent. */
    SERVE_CONSENT_PAGE: boolFromEnv,
    /** Must be explicitly set to start a production process on non-persistent storage. */
    ALLOW_EPHEMERAL_STORAGE_IN_PRODUCTION: boolFromEnv,

    SUPABASE_URL: z.url().optional(),
    SUPABASE_ANON_KEY: z.string().optional(),
    SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),
    REDIS_URL: z.string().optional(),

    RATE_LIMIT_PER_MINUTE_IP: z.coerce.number().int().positive().default(120),
    RATE_LIMIT_PER_MINUTE_USER: z.coerce.number().int().positive().default(60),

    /** Website research crawler. */
    CRAWLER_USER_AGENT: z.string().default('ClientHuntBot/0.2 (+https://clienthunt.ai/bot)'),
    CRAWLER_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
    CRAWLER_MAX_BYTES: z.coerce.number().int().positive().default(2_000_000),
    /** Test/dev only: allow fetching private and loopback addresses. Refused in production. */
    CRAWLER_ALLOW_PRIVATE_NETWORKS: boolFromEnv,
    /** Return email addresses that look like an individual person's (e.g. jane.doe@). Off by default (data minimisation). */
    CONTACTS_INCLUDE_PERSONAL_EMAILS: boolFromEnv,

    /** External providers: none are integrated yet. Presence of a key does not enable a provider by itself. */
    /** Business search sources, tried in this order: foursquare, openstreetmap. */
    BUSINESS_SEARCH_PROVIDERS: csv.pipe(z.array(z.enum(['foursquare', 'openstreetmap']))),
    FOURSQUARE_API_KEY: z.string().optional(),
    FOURSQUARE_API_VERSION: z.string().default('2025-06-17'),
    FOURSQUARE_BASE_URL: z.url().optional(),
    /** OpenStreetMap services. The public servers are rate limited; use your own or a paid host at volume. */
    OSM_OVERPASS_URL: z.url().optional(),
    OSM_NOMINATIM_URL: z.url().optional(),
    /** Contact email sent to Nominatim, as its usage policy requires. */
    OSM_CONTACT_EMAIL: z.email().optional(),
    /** Freelance/remote job boards, tried in this order: himalayas, remoteok, jobicy. */
    JOB_SEARCH_PROVIDERS: csv.pipe(z.array(z.enum(['himalayas', 'remoteok', 'jobicy']))),
    HIMALAYAS_API_URL: z.url().optional(),
    REMOTEOK_API_URL: z.url().optional(),
    JOBICY_API_URL: z.url().optional(),
    EMAIL_VERIFICATION_PROVIDER: z.string().optional(),
    EMAIL_VERIFICATION_API_KEY: z.string().optional(),
    LLM_PROVIDER: z.string().optional(),
    LLM_API_KEY: z.string().optional(),

    /** Billing. Plan prices live in config/plans.json, never in env or code. */
    PLANS_CONFIG_PATH: z.string().optional(),
    BILLING_PROVIDER: z.enum(['none', 'bachs']).default('none'),
    /** sk_sandbox_… or sk_live_… (live keys are refused outside production). Server-side only. */
    BACHS_API_KEY: z.string().optional(),
    /** Webhook endpoint signing secret(s); list two during a rotation. */
    BACHS_WEBHOOK_SECRETS: csv,
    /** Override the API host (tests, proxies). Defaults from the key prefix. */
    BACHS_API_BASE_URL: z.url().optional(),
    /** Product mapping file; defaults to config/billing-catalog.<sandbox|production>.json. */
    BILLING_CATALOG_PATH: z.string().optional(),
    /** Pages on your own domain that Bachs returns customers to after checkout. */
    BILLING_SUCCESS_URL: z.url().optional(),
    BILLING_CANCEL_URL: z.url().optional(),
    /** Origins allowed to call /billing/* from a browser (your own billing page). */
    BILLING_ALLOWED_ORIGINS: csv,
  })
  .superRefine((env, ctx) => {
    if (env.STORAGE_DRIVER === 'postgres' && !env.DATABASE_URL) {
      ctx.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: 'DATABASE_URL is required when STORAGE_DRIVER=postgres' });
    }
    if (env.SERVE_CONSENT_PAGE && (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY)) {
      ctx.addIssue({ code: 'custom', path: ['SUPABASE_URL'], message: 'SUPABASE_URL and SUPABASE_ANON_KEY are required for the consent page' });
    }
    if (env.BUSINESS_SEARCH_PROVIDERS.includes('foursquare') && !env.FOURSQUARE_API_KEY) {
      ctx.addIssue({ code: 'custom', path: ['FOURSQUARE_API_KEY'], message: 'FOURSQUARE_API_KEY is required to use foursquare' });
    }
    if (env.BUSINESS_SEARCH_PROVIDERS.includes('openstreetmap') && !env.OSM_CONTACT_EMAIL) {
      ctx.addIssue({ code: 'custom', path: ['OSM_CONTACT_EMAIL'], message: 'OSM_CONTACT_EMAIL is required by the Nominatim usage policy' });
    }
    if (env.BILLING_PROVIDER === 'bachs') {
      if (!env.BACHS_API_KEY || !/^sk_(sandbox|live)_/.test(env.BACHS_API_KEY)) {
        ctx.addIssue({ code: 'custom', path: ['BACHS_API_KEY'], message: 'BACHS_API_KEY must start with sk_sandbox_ or sk_live_' });
      } else if (env.BACHS_API_KEY.startsWith('sk_live_') && env.NODE_ENV !== 'production') {
        ctx.addIssue({ code: 'custom', path: ['BACHS_API_KEY'], message: 'live Bachs keys are only allowed when NODE_ENV=production' });
      }
      if (env.BACHS_WEBHOOK_SECRETS.length === 0) {
        ctx.addIssue({ code: 'custom', path: ['BACHS_WEBHOOK_SECRETS'], message: 'a webhook signing secret is required to accept payments' });
      }
      for (const key of ['BILLING_SUCCESS_URL', 'BILLING_CANCEL_URL'] as const) {
        if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required when BILLING_PROVIDER=bachs` });
      }
    }
    if (env.AUTH_MODE === 'jwt') {
      for (const key of ['AUTH_ISSUER', 'AUTH_JWKS_URL'] as const) {
        if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required when AUTH_MODE=jwt` });
      }
    }
    if (env.NODE_ENV === 'production') {
      if (env.AUTH_MODE === 'dev') {
        ctx.addIssue({ code: 'custom', path: ['AUTH_MODE'], message: 'AUTH_MODE=dev is not allowed in production' });
      }
      if (env.CRAWLER_ALLOW_PRIVATE_NETWORKS) {
        ctx.addIssue({
          code: 'custom',
          path: ['CRAWLER_ALLOW_PRIVATE_NETWORKS'],
          message: 'Private network crawling is not allowed in production',
        });
      }
      if (env.STORAGE_DRIVER === 'memory' && !env.ALLOW_EPHEMERAL_STORAGE_IN_PRODUCTION) {
        ctx.addIssue({
          code: 'custom',
          path: ['STORAGE_DRIVER'],
          message: 'memory storage loses all data on restart; set ALLOW_EPHEMERAL_STORAGE_IN_PRODUCTION=true to accept this',
        });
      }
      if (env.EXPOSE_UNCONFIGURED_TOOLS) {
        ctx.addIssue({ code: 'custom', path: ['EXPOSE_UNCONFIGURED_TOOLS'], message: 'Unconfigured tools must not be listed in production' });
      }
      if (!env.PUBLIC_MCP_URL) {
        ctx.addIssue({ code: 'custom', path: ['PUBLIC_MCP_URL'], message: 'PUBLIC_MCP_URL is required in production' });
      }
    }
  });

export type AppConfig = z.infer<typeof EnvSchema>;

export class ConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'ConfigError';
  }
}

export function loadConfig(source: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): AppConfig {
  // Treat empty values (e.g. "AUTH_ISSUER=" copied from .env.example) as unset.
  const cleaned: Record<string, string> = Object.fromEntries(
    Object.entries(source).filter((e): e is [string, string] => e[1] !== undefined && e[1].trim() !== ''),
  );
  // With Supabase Auth, the issuer and JWKS follow from the project URL.
  const supabase = cleaned['SUPABASE_URL']?.replace(/\/$/, '');
  if (supabase && (cleaned['AUTH_MODE'] ?? 'jwt') === 'jwt') {
    cleaned['AUTH_ISSUER'] ??= `${supabase}/auth/v1`;
    cleaned['AUTH_JWKS_URL'] ??= `${supabase}/auth/v1/.well-known/jwks.json`;
  }
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
  }
  return parsed.data;
}
