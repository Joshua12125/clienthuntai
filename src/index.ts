import type { Server } from 'node:http';
import type { OAuthTokenVerifier } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import { DevTokenVerifier, JwtTokenVerifier } from './auth/verifiers.js';
import { ConfigError, loadConfig, type AppConfig } from './config/env.js';
import { buildDeps, type Deps } from './container.js';
import { createHttpApp } from './http/app.js';
import { createLogger } from './lib/logger.js';
import { PLAN_IDS, type PlanId } from './subscriptions/plans.js';
import { PgDb } from './db/db.js';
import { migrate } from './db/migrate.js';
import { pruneExpired } from './db/pgRepositories.js';

export async function buildVerifier(config: AppConfig, deps: Deps): Promise<OAuthTokenVerifier> {
  if (config.AUTH_MODE === 'dev') {
    const entries = DevTokenVerifier.parse(config.DEV_AUTH_TOKENS);
    // Dev tokens may pin a plan so plan behaviour can be exercised locally.
    for (const e of entries) {
      if (e.plan && (PLAN_IDS as readonly string[]).includes(e.plan)) {
        const now = new Date();
        await deps.subscriptionRepo.upsert({
          userId: e.userId,
          planId: e.plan as PlanId,
          status: 'active',
          interval: 'month',
          currentPeriodStart: now,
          currentPeriodEnd: new Date(now.getTime() + 30 * 86_400_000),
          cancelAtPeriodEnd: false,
          updatedAt: now,
        });
      }
    }
    deps.logger.warn({ users: entries.length }, 'AUTH_MODE=dev: static development tokens are accepted');
    return new DevTokenVerifier(entries);
  }
  return new JwtTokenVerifier({
    issuer: config.AUTH_ISSUER!,
    jwksUrl: config.AUTH_JWKS_URL!,
    ...(config.AUTH_AUDIENCE ? { audience: config.AUTH_AUDIENCE } : {}),
  });
}

async function main() {
  let config: AppConfig;
  try {
    config = loadConfig();
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(e.message);
      process.exit(1);
    }
    throw e;
  }
  const logger = createLogger(config.LOG_LEVEL, config.NODE_ENV === 'development');
  const deps = buildDeps(config, logger);
  if (deps.db instanceof PgDb && config.RUN_MIGRATIONS_ON_START) {
    const applied = await deps.db.asOwner((q) => migrate((sql, params) => q(sql, params)));
    logger.info({ applied }, 'database migrations checked');
  }
  const verifier = await buildVerifier(config, deps);
  const app = createHttpApp(deps, verifier);

  if (config.STORAGE_DRIVER === 'memory') {
    logger.warn('STORAGE_DRIVER=memory: prospects, usage and subscriptions are lost on restart');
  }
  let maintenance: NodeJS.Timeout | undefined;
  if (deps.db instanceof PgDb) {
    const db = deps.db;
    // Retention promised in the privacy policy.
    const prune = () => pruneExpired(db).then((r) => logger.info({ pruned: r }, 'retention clean-up')).catch((err) => logger.error({ err }, 'retention clean-up failed'));
    maintenance = setInterval(prune, 3_600_000);
    maintenance.unref();
    void prune();
  }

  const server: Server = app.listen(config.PORT, config.HOST, () => {
    logger.info({ host: config.HOST, port: config.PORT, authMode: config.AUTH_MODE }, 'ClientHunt MCP server listening on /mcp');
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutting down');
    server.close(async () => {
      if (maintenance) clearInterval(maintenance);
      await deps.jobs.drain();
      await deps.db?.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  void main();
}
