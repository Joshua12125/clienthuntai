import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import type { AppConfig } from './config/env.js';
import type { Logger } from './lib/logger.js';
import { MemoryAuditLog, type AuditLog } from './audit/auditLog.js';
import { fileURLToPath } from 'node:url';
import { BachsBillingProvider } from './billing/bachs.js';
import { NotConfiguredBillingProvider, type BillingProvider } from './billing/billingProvider.js';
import { BillingService, MemoryProcessedEventStore } from './billing/billingService.js';
import { BillingCatalog } from './billing/catalog.js';
import { CATALOG } from './subscriptions/plans.js';
import { PgDb, type Db } from './db/db.js';
import {
  PgAuditLog,
  PgOutreachRepository,
  PgProcessedEventStore,
  PgProspectRepository,
  PgSearchRepository,
  PgSubscriptionRepository,
  PgUsageRepository,
} from './db/pgRepositories.js';
import { InProcessJobQueue, type JobQueue } from './lib/jobQueue.js';
import { MemoryRateLimiter, type RateLimiter } from './lib/rateLimiter.js';
import { buildProviders } from './providers/registry.js';
import type { ProviderRegistry } from './providers/types.js';
import {
  MemoryOutreachRepository,
  MemoryProspectRepository,
  MemorySearchRepository,
  type OutreachRepository,
  type ProspectRepository,
  type SearchRepository,
} from './repositories/repositories.js';
import { DiscoveryService } from './services/discovery.js';
import { OutreachService } from './services/outreach.js';
import { ProspectService } from './services/prospects.js';
import { ResearchService, VerificationService } from './services/research.js';
import { EntitlementService, MemorySubscriptionRepository, type SubscriptionRepository } from './subscriptions/subscriptions.js';
import { MemoryUsageRepository, UsageService, type UsageRepository } from './usage/usage.js';

/** Everything a request needs, built once at startup. Swap implementations here. */
export interface Deps {
  config: AppConfig;
  /** Postgres when STORAGE_DRIVER=postgres; null for in-memory development storage. */
  db: Db | null;
  /** RFC 9728 metadata URL for this MCP endpoint, when PUBLIC_MCP_URL is set. */
  resourceMetadataUrl?: string;
  logger: Logger;
  subscriptionRepo: SubscriptionRepository;
  usageRepo: UsageRepository;
  entitlements: EntitlementService;
  usage: UsageService;
  billing: BillingProvider;
  billingCatalog: BillingCatalog | null;
  billingService: BillingService;
  audit: AuditLog;
  providers: ProviderRegistry;
  jobs: JobQueue;
  userRateLimiter: RateLimiter;
  ipRateLimiter: RateLimiter;
  repos: { prospects: ProspectRepository; searches: SearchRepository; outreach: OutreachRepository };
  services: {
    discovery: DiscoveryService;
    research: ResearchService;
    verification: VerificationService;
    prospects: ProspectService;
    outreach: OutreachService;
  };
}

export function defaultCatalogPath(environment: 'sandbox' | 'production') {
  return fileURLToPath(new URL(`../config/billing-catalog.${environment}.json`, import.meta.url));
}

export function buildBilling(config: AppConfig, logger: Logger): { provider: BillingProvider; catalog: BillingCatalog | null } {
  if (config.BILLING_PROVIDER !== 'bachs') return { provider: new NotConfiguredBillingProvider(), catalog: null };
  const provider = new BachsBillingProvider({
    apiKey: config.BACHS_API_KEY!,
    webhookSecrets: config.BACHS_WEBHOOK_SECRETS,
    logger,
    ...(config.BACHS_API_BASE_URL ? { baseUrl: config.BACHS_API_BASE_URL } : {}),
  });
  const env = provider.environment;
  const catalog = BillingCatalog.load(config.BILLING_CATALOG_PATH ?? defaultCatalogPath(env), env);
  const problems = catalog.problems(CATALOG);
  if (problems.length) logger.error({ problems }, 'Bachs catalog does not match config/plans.json; run npm run billing:sync. Checkout is disabled until fixed.');
  return { provider, catalog };
}

export function buildDeps(
  config: AppConfig,
  logger: Logger,
  overrides: Partial<Pick<Deps, 'providers' | 'subscriptionRepo' | 'usageRepo' | 'billing' | 'billingCatalog' | 'db'>> & { now?: () => Date } = {},
): Deps {
  const db: Db | null =
    overrides.db !== undefined
      ? overrides.db
      : config.STORAGE_DRIVER === 'postgres'
        ? new PgDb({ connectionString: config.DATABASE_URL!, ssl: config.DATABASE_SSL, max: config.DATABASE_POOL_MAX })
        : null;
  const subscriptionRepo = overrides.subscriptionRepo ?? (db ? new PgSubscriptionRepository(db) : new MemorySubscriptionRepository());
  const usageRepo = overrides.usageRepo ?? (db ? new PgUsageRepository(db) : new MemoryUsageRepository());
  const providers = overrides.providers ?? buildProviders(config, logger);
  const jobs = new InProcessJobQueue(logger);
  const repos = db
    ? { prospects: new PgProspectRepository(db), searches: new PgSearchRepository(db), outreach: new PgOutreachRepository(db) }
    : { prospects: new MemoryProspectRepository(), searches: new MemorySearchRepository(), outreach: new MemoryOutreachRepository() };
  const discovery = new DiscoveryService(providers, repos.searches, jobs);
  const prospects = new ProspectService(repos.prospects, repos.searches, repos.outreach, (u, s, r) => discovery.resolveResult(u, s, r));
  const built = overrides.billing ? { provider: overrides.billing, catalog: overrides.billingCatalog ?? null } : buildBilling(config, logger);
  const audit: AuditLog = db ? new PgAuditLog(db, logger) : new MemoryAuditLog(logger);
  const events = db ? new PgProcessedEventStore(db) : new MemoryProcessedEventStore();
  const billingService = new BillingService(built.provider, built.catalog, subscriptionRepo, events, audit, logger, {
    ...(config.BILLING_SUCCESS_URL ? { successUrl: config.BILLING_SUCCESS_URL } : {}),
    ...(config.BILLING_CANCEL_URL ? { cancelUrl: config.BILLING_CANCEL_URL } : {}),
    ...(overrides.now ? { now: overrides.now } : {}),
  });
  return {
    config,
    db,
    ...(config.PUBLIC_MCP_URL ? { resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(new URL(config.PUBLIC_MCP_URL)) } : {}),
    logger,
    subscriptionRepo,
    usageRepo,
    entitlements: new EntitlementService(subscriptionRepo, overrides.now, config.PLANS_INFO_URL),
    usage: new UsageService(usageRepo),
    billing: built.provider,
    billingCatalog: built.catalog,
    billingService,
    audit,
    providers,
    jobs,
    userRateLimiter: new MemoryRateLimiter(config.RATE_LIMIT_PER_MINUTE_USER),
    ipRateLimiter: new MemoryRateLimiter(config.RATE_LIMIT_PER_MINUTE_IP),
    repos,
    services: {
      discovery,
      research: new ResearchService(providers, repos.prospects, { includePersonalEmails: config.CONTACTS_INCLUDE_PERSONAL_EMAILS }),
      verification: new VerificationService(providers, repos.prospects),
      prospects,
      outreach: new OutreachService(repos.outreach, prospects),
    },
  };
}
