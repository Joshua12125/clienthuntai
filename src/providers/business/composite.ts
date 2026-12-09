import type { Logger } from '../../lib/logger.js';
import { AppError } from '../../lib/errors.js';
import type { BusinessResult, BusinessSearchProvider, BusinessSearchQuery, BusinessSearchService } from '../types.js';

export function domainOf(website: string | undefined): string | undefined {
  if (!website) return undefined;
  try {
    return new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

/**
 * Queries providers in the configured order until the limit is filled, removes
 * duplicates (same website domain, or same name and location) and records which
 * providers contributed so their attribution can be shown. A provider that fails
 * is skipped if another one returns results; if all fail, the error surfaces.
 */
export class CompositeBusinessSearch implements BusinessSearchService {
  constructor(
    private readonly providers: BusinessSearchProvider[],
    private readonly logger?: Logger,
  ) {}

  get providerNames() {
    return this.providers.map((p) => p.name);
  }

  async search(q: BusinessSearchQuery) {
    const items: BusinessResult[] = [];
    const seen = new Set<string>();
    const used = new Set<string>();
    let lastError: unknown;
    for (const p of this.providers) {
      if (items.length >= q.limit) break;
      let batch: BusinessResult[];
      try {
        batch = await p.searchBusinesses({ ...q, limit: q.limit - items.length });
      } catch (e) {
        lastError = e;
        this.logger?.warn({ provider: p.name, err: e }, 'business search provider failed');
        continue;
      }
      for (const r of batch) {
        const keys = [domainOf(r.website), `${r.name.trim().toLowerCase()}|${(r.location ?? '').trim().toLowerCase()}`].filter(Boolean) as string[];
        if (keys.some((k) => seen.has(k))) continue;
        keys.forEach((k) => seen.add(k));
        items.push(r);
        used.add(p.name);
        if (items.length >= q.limit) break;
      }
    }
    if (items.length === 0 && lastError) {
      throw lastError instanceof AppError ? lastError : new AppError('PROVIDER_ERROR', 'Business search providers are unavailable right now. No usage was charged.');
    }
    return { items, attribution: this.providers.filter((p) => used.has(p.name)).map((p) => p.attribution) };
  }

  async hydrate(provider: string, refs: string[]) {
    const p = this.providers.find((x) => x.name === provider);
    if (!p?.getByRefs || refs.length === 0) return [];
    return p.getByRefs(refs);
  }
}
