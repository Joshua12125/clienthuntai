import { randomUUID } from 'node:crypto';
import type { JobResultItem, OpportunitySearch, SearchResultItem, StoredResultRef } from '../domain/types.js';
import { AppError, Errors } from '../lib/errors.js';
import type { JobQueue } from '../lib/jobQueue.js';
import type { SearchRepository } from '../repositories/repositories.js';
import type { BusinessSearchQuery, JobSearchQuery, ProviderRegistry } from '../providers/types.js';

/**
 * Business and job discovery. Results come only from a configured provider and
 * always keep the provider's source URL. With no provider configured, every
 * call fails with PROVIDER_NOT_CONFIGURED before any usage is charged.
 */
export class DiscoveryService {
  constructor(
    private readonly providers: ProviderRegistry,
    private readonly searches: SearchRepository,
    private readonly jobs: JobQueue,
  ) {}

  assertBusinessProvider() {
    if (!this.providers.businessSearch) throw Errors.providerNotConfigured('business search');
    return this.providers.businessSearch;
  }

  assertJobProvider() {
    if (!this.providers.jobSearch) throw Errors.providerNotConfigured('freelance job search');
    return this.providers.jobSearch;
  }

  private async runBusinesses(q: BusinessSearchQuery): Promise<{ results: SearchResultItem[]; stored: (SearchResultItem | StoredResultRef)[]; attribution: string[] }> {
    const provider = this.assertBusinessProvider();
    const { items, attribution } = await this.callProvider(() => provider.search(q));
    // Results without a usable source URL are dropped: every result must be traceable.
    const results: SearchResultItem[] = [];
    const stored: (SearchResultItem | StoredResultRef)[] = [];
    for (const r of items.filter((x) => isHttpUrl(x.sourceUrl)).slice(0, q.limit)) {
      const { retention, ...item } = r;
      const full: SearchResultItem = { ...item, resultId: randomUUID() };
      results.push(full);
      // Providers whose terms forbid storing their data keep only their ID here.
      stored.push(retention === 'ids_only' ? { resultId: full.resultId, provider: r.provider, providerRef: r.providerRef, stub: true } : full);
    }
    return { results, stored, attribution };
  }

  /** Replaces stored ID-only references with fresh details from the provider. */
  async hydrate(items: OpportunitySearch['results']): Promise<{ items: (SearchResultItem | JobResultItem)[]; unavailable: number }> {
    const stubs = items.filter((i): i is StoredResultRef => 'stub' in i);
    if (!stubs.length) return { items: items as (SearchResultItem | JobResultItem)[], unavailable: 0 };
    const fresh = new Map<string, SearchResultItem>();
    const byProvider = new Map<string, StoredResultRef[]>();
    for (const s of stubs) byProvider.set(s.provider, [...(byProvider.get(s.provider) ?? []), s]);
    for (const [provider, refs] of byProvider) {
      const got = this.providers.businessSearch ? await this.callProvider(() => this.providers.businessSearch!.hydrate(provider, refs.map((r) => r.providerRef))) : [];
      for (const ref of refs) {
        const match = got.find((g) => g.providerRef === ref.providerRef);
        if (match) {
          const { retention: _r, ...item } = match;
          fresh.set(ref.resultId, { ...item, resultId: ref.resultId });
        }
      }
    }
    const out: (SearchResultItem | JobResultItem)[] = [];
    let unavailable = 0;
    for (const i of items) {
      if (!('stub' in i)) out.push(i);
      else if (fresh.has(i.resultId)) out.push(fresh.get(i.resultId)!);
      else unavailable++;
    }
    return { items: out, unavailable };
  }

  /** One result from a saved search, with fresh details if only its ID was stored. */
  async resolveResult(userId: string, searchId: string, resultId: string): Promise<SearchResultItem | undefined> {
    const s = await this.searches.get(userId, searchId);
    const item = s?.results.find((r) => r.resultId === resultId);
    if (!item) return undefined;
    const { items } = await this.hydrate([item]);
    const first = items[0];
    return first && 'name' in first ? first : undefined;
  }

  private async runJobs(q: JobSearchQuery): Promise<{ results: JobResultItem[]; attribution: string[] }> {
    const provider = this.assertJobProvider();
    const { items, attribution } = await this.callProvider(() => provider.search(q));
    const results = items.filter((r) => isHttpUrl(r.url)).slice(0, q.limit).map((r) => ({ ...r, resultId: randomUUID() }));
    return { results, attribution };
  }

  async searchBusinesses(userId: string, q: BusinessSearchQuery): Promise<OpportunitySearch> {
    const { results, stored, attribution } = await this.runBusinesses(q);
    const saved = await this.store(userId, 'businesses', q, 'completed', stored, attribution);
    return { ...saved, results };
  }

  async searchJobs(userId: string, q: JobSearchQuery): Promise<OpportunitySearch> {
    const { results, attribution } = await this.runJobs(q);
    return this.store(userId, 'jobs', q, 'completed', results, attribution);
  }

  /** Creates a queued search that runs in the background. Poll with get_search_status. */
  async createSearch(
    userId: string,
    kind: 'businesses' | 'jobs',
    q: BusinessSearchQuery | JobSearchQuery,
    /** Called when the background run fails, so the caller can refund usage. */
    onFailed?: () => Promise<void>,
  ): Promise<OpportunitySearch> {
    if (kind === 'businesses') this.assertBusinessProvider();
    else this.assertJobProvider();
    const search = await this.store(userId, kind, q, 'queued', []);
    await this.jobs.enqueue(`search:${search.id}`, async () => {
      await this.searches.update({ ...search, status: 'running', updatedAt: new Date().toISOString() });
      try {
        if (kind === 'businesses') {
          const { stored, attribution } = await this.runBusinesses(q as BusinessSearchQuery);
          await this.searches.update({ ...search, status: 'completed', results: stored, attribution, updatedAt: new Date().toISOString() });
        } else {
          const { results, attribution } = await this.runJobs(q as JobSearchQuery);
          await this.searches.update({ ...search, status: 'completed', results, attribution, updatedAt: new Date().toISOString() });
        }
      } catch (e) {
        const err = e instanceof AppError ? { code: e.code, message: e.message } : { code: 'PROVIDER_ERROR', message: 'Search failed' };
        await this.searches.update({ ...search, status: 'failed', error: err, updatedAt: new Date().toISOString() });
        await onFailed?.();
      }
    });
    return search;
  }

  async get(userId: string, id: string) {
    const s = await this.searches.get(userId, id);
    if (!s) throw Errors.notFound('Search');
    return s;
  }

  private async callProvider<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof AppError) throw e;
      throw new AppError('PROVIDER_ERROR', 'The search provider returned an error. No usage was charged.');
    }
  }

  private async store(
    userId: string,
    kind: 'businesses' | 'jobs',
    q: object,
    status: OpportunitySearch['status'],
    results: OpportunitySearch['results'],
    attribution?: string[],
  ) {
    const now = new Date().toISOString();
    return this.searches.create({
      id: randomUUID(),
      userId,
      kind,
      query: { ...q },
      status,
      results,
      createdAt: now,
      updatedAt: now,
      ...(attribution?.length ? { attribution } : {}),
    });
  }
}

function isHttpUrl(v: string | undefined) {
  if (!v) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}
