/**
 * Synchronises Bachs products with config/plans.json (one product per paid plan per billing cycle).
 *   npm run billing:sync              dry run: shows what would change
 *   npm run billing:sync -- --apply   creates missing products and writes config/billing-catalog.<env>.json
 * Needs BILLING_PROVIDER=bachs and BACHS_API_KEY (use an sk_sandbox_ key first).
 */
import { loadConfig } from '../src/config/env.js';
import { buildBilling, defaultCatalogPath } from '../src/container.js';
import { syncCatalog } from '../src/billing/catalog.js';
import { createLogger } from '../src/lib/logger.js';
import { CATALOG } from '../src/subscriptions/plans.js';

async function main() {
  const apply = process.argv.includes('--apply');
  const config = loadConfig();
  if (config.BILLING_PROVIDER !== 'bachs') throw new Error('Set BILLING_PROVIDER=bachs and BACHS_API_KEY first');
  const { provider, catalog } = buildBilling(config, createLogger('warn'));
  if (!catalog) throw new Error('No billing catalog');
  const actions = await syncCatalog(provider, catalog, CATALOG, { apply });
  console.log(`Bachs ${provider.environment} — ${apply ? 'APPLY' : 'dry run'}\n`);
  for (const a of actions) {
    console.log(`${a.action.padEnd(8)} ${a.planId}/${a.interval} $${a.amount}${a.productId ? `  ${a.productId}` : ''}`);
    if (a.note) console.log(`         note: ${a.note}`);
  }
  if (apply) {
    const path = config.BILLING_CATALOG_PATH ?? defaultCatalogPath(provider.environment);
    catalog.save(path);
    console.log(`\nWrote ${path}`);
    const old = actions.filter((a) => a.previousProductId && a.action !== 'ok');
    if (old.length) console.log('Old products were not archived. Archive them in the Bachs dashboard once no subscriber uses them.');
  } else if (actions.some((a) => a.action !== 'ok')) {
    console.log('\nRun again with --apply to make these changes.');
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
