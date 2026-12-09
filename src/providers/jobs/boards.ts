import { AppError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import type { JobResult, JobSearchProvider, JobSearchQuery, JobSearchService } from '../types.js';

/**
 * Public remote-job boards whose terms allow showing their jobs in another
 * product, with a credit and a link back to the job on their site:
 *
 *  - Himalayas: may be shown "on your own job board, site or app without asking";
 *    visible credit + link back; Apply must use `applicationLink`; don't pass jobs on
 *    to other job boards or aggregators.            https://himalayas.app/docs/remote-jobs-api
 *  - Remote OK: link back to the job's Remote OK URL (a followed link) and name
 *    Remote OK as the source; don't use its logo.  https://remoteok.com/api
 *  - Jobicy: may be used in your own products without individual permission; keep
 *    Jobicy as source and its job URL; poll at most once an hour.
 *                                                    https://github.com/Jobicy/remote-jobs-api
 *
 * Not used: Remotive (its terms forbid showing jobs to collect sign-ups, and
 * ClientHunt requires an account); We Work Remotely (forbids storing its data);
 * Upwork/Freelancer.com (no public licence for this use found).
 */

type Json = Record<string, any>;

async function getJson(url: string, userAgent: string, timeoutMs: number, logger?: Logger, name = 'job board'): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { 'User-Agent': userAgent, Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    logger?.warn({ err, board: name }, 'job board request failed');
    throw new AppError('PROVIDER_ERROR', `${name} could not be reached.`);
  }
  if (!res.ok) throw new AppError('PROVIDER_ERROR', `${name} returned an error.`, { providerStatus: res.status });
  return res.json();
}

/** True when any skill/keyword appears as a whole word in the text. */
export function matchesTerms(text: string, terms: string[]): boolean {
  const hay = text.toLowerCase();
  return terms.some((t) => {
    const needle = t.trim().toLowerCase();
    if (!needle) return false;
    const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`).test(hay);
  });
}

const isoFrom = (v: unknown): string | undefined => {
  if (typeof v === 'number') return new Date(v * 1000).toISOString();
  if (typeof v === 'string') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  return undefined;
};

const salary = (min: unknown, max: unknown, currency?: unknown, period?: unknown) => {
  const lo = typeof min === 'number' && min > 0 ? min : undefined;
  const hi = typeof max === 'number' && max > 0 ? max : undefined;
  if (!lo && !hi) return undefined;
  const cur = typeof currency === 'string' && currency ? `${currency} ` : '';
  const range = lo && hi ? `${lo.toLocaleString('en-US')}–${hi.toLocaleString('en-US')}` : (lo ?? hi)!.toLocaleString('en-US');
  return `${cur}${range}${typeof period === 'string' && period ? ` per ${period}` : ''}`;
};

const strip = (html: unknown, max = 200) =>
  typeof html === 'string'
    ? html.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || undefined
    : undefined;

/** Small time-based cache so feed boards are polled within their fair-use limits. */
class TtlCache<T> {
  private readonly items = new Map<string, { at: number; value: Promise<T> }>();
  constructor(private readonly ttlMs: number) {}
  get(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.items.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.value;
    const value = load();
    this.items.set(key, { at: Date.now(), value });
    value.catch(() => this.items.delete(key));
    if (this.items.size > 500) this.items.delete(this.items.keys().next().value!);
    return value;
  }
}

interface BoardOpts {
  userAgent: string;
  url?: string;
  timeoutMs?: number;
  logger?: Logger;
}

export class HimalayasBoard implements JobSearchProvider {
  readonly name = 'himalayas';
  readonly attribution = 'Jobs from Himalayas (himalayas.app)';
  private readonly cache = new TtlCache<JobResult[]>(60 * 60_000);
  constructor(private readonly opts: BoardOpts) {}

  async searchJobs(q: JobSearchQuery): Promise<JobResult[]> {
    const terms = [...q.skills, ...(q.keywords ?? [])].join(' ');
    const params = new URLSearchParams({ q: terms, sort: 'recent', page: '1' });
    const url = `${(this.opts.url ?? 'https://himalayas.app/jobs/api/search').replace(/\/$/, '')}?${params}`;
    return this.cache.get(url, async () => {
      const res = (await getJson(url, this.opts.userAgent, this.opts.timeoutMs ?? 15_000, this.opts.logger, 'Himalayas')) as Json;
      return ((res['jobs'] as Json[] | undefined) ?? [])
        .filter((j) => typeof j['title'] === 'string' && typeof j['applicationLink'] === 'string')
        .map((j) => {
          const where = Array.isArray(j['locationRestrictions']) && j['locationRestrictions'].length ? j['locationRestrictions'].join(', ') : 'Worldwide';
          const postedAt = isoFrom(j['pubDate']);
          const budget = salary(j['minSalary'], j['maxSalary'], j['currency']);
          return {
            title: j['title'],
            platform: 'Himalayas',
            url: j['applicationLink'], // terms: Apply must use applicationLink
            provider: this.name,
            location: where,
            ...(typeof j['companyName'] === 'string' ? { company: j['companyName'] } : {}),
            ...(postedAt ? { postedAt } : {}),
            ...(budget ? { budget } : {}),
            ...(strip(j['excerpt']) ? { snippet: strip(j['excerpt'])! } : {}),
          } satisfies JobResult;
        });
    });
  }
}

export class RemoteOkBoard implements JobSearchProvider {
  readonly name = 'remoteok';
  readonly attribution = 'Jobs from Remote OK (remoteok.com)';
  private readonly cache = new TtlCache<Json[]>(60 * 60_000);
  constructor(private readonly opts: BoardOpts) {}

  async searchJobs(q: JobSearchQuery): Promise<JobResult[]> {
    const url = this.opts.url ?? 'https://remoteok.com/api';
    // One feed for the whole board, fetched at most hourly, filtered here.
    const feed = await this.cache.get(url, async () => {
      const raw = await getJson(url, this.opts.userAgent, this.opts.timeoutMs ?? 20_000, this.opts.logger, 'Remote OK');
      return Array.isArray(raw) ? (raw as Json[]).filter((x) => x && typeof x['position'] === 'string') : [];
    });
    const terms = [...q.skills, ...(q.keywords ?? [])];
    return feed
      .filter((j) => matchesTerms([j['position'], ...(Array.isArray(j['tags']) ? j['tags'] : []), strip(j['description'], 2000) ?? ''].join(' '), terms))
      .filter((j) => typeof j['url'] === 'string')
      .map((j) => {
        const postedAt = isoFrom(j['date']) ?? isoFrom(j['epoch']);
        const budget = salary(j['salary_min'], j['salary_max'], 'USD');
        return {
          title: j['position'],
          platform: 'Remote OK',
          url: j['url'], // terms: link back to the job's Remote OK URL
          provider: this.name,
          ...(typeof j['company'] === 'string' ? { company: j['company'] } : {}),
          ...(typeof j['location'] === 'string' && j['location'] ? { location: j['location'] } : {}),
          ...(postedAt ? { postedAt } : {}),
          ...(budget ? { budget } : {}),
          ...(Array.isArray(j['tags']) && j['tags'].length ? { snippet: `Tags: ${j['tags'].slice(0, 8).join(', ')}` } : {}),
        } satisfies JobResult;
      });
  }
}

export class JobicyBoard implements JobSearchProvider {
  readonly name = 'jobicy';
  readonly attribution = 'Jobs from Jobicy (jobicy.com)';
  // Fair use: automated polling no more than once an hour.
  private readonly cache = new TtlCache<Json[]>(60 * 60_000);
  constructor(private readonly opts: BoardOpts) {}

  async searchJobs(q: JobSearchQuery): Promise<JobResult[]> {
    const url = `${(this.opts.url ?? 'https://jobicy.com/api/v2/remote-jobs').replace(/\/$/, '')}?count=100`;
    const feed = await this.cache.get(url, async () => {
      const raw = (await getJson(url, this.opts.userAgent, this.opts.timeoutMs ?? 20_000, this.opts.logger, 'Jobicy')) as Json;
      return Array.isArray(raw['jobs']) ? (raw['jobs'] as Json[]) : [];
    });
    const terms = [...q.skills, ...(q.keywords ?? [])];
    return feed
      .filter((j) => typeof j['jobTitle'] === 'string' && typeof j['url'] === 'string')
      .filter((j) => matchesTerms([j['jobTitle'], ...(Array.isArray(j['jobIndustry']) ? j['jobIndustry'] : []), strip(j['jobExcerpt'], 1000) ?? ''].join(' '), terms))
      .map((j) => {
        const postedAt = isoFrom(j['pubDate']);
        const budget = salary(j['salaryMin'], j['salaryMax'], j['salaryCurrency'], j['salaryPeriod']);
        return {
          title: j['jobTitle'],
          platform: 'Jobicy',
          url: j['url'], // terms: preserve the canonical Jobicy job URL
          provider: this.name,
          ...(typeof j['companyName'] === 'string' ? { company: j['companyName'] } : {}),
          ...(typeof j['jobGeo'] === 'string' ? { location: j['jobGeo'] } : {}),
          ...(postedAt ? { postedAt } : {}),
          ...(budget ? { budget } : {}),
          ...(strip(j['jobExcerpt']) ? { snippet: strip(j['jobExcerpt'])! } : {}),
        } satisfies JobResult;
      });
  }
}

/** Queries each board, keeps recent matches, removes duplicates and credits the boards used. */
export class CompositeJobSearch implements JobSearchService {
  constructor(
    private readonly boards: JobSearchProvider[],
    private readonly logger?: Logger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get providerNames() {
    return this.boards.map((b) => b.name);
  }

  async search(q: JobSearchQuery) {
    const cutoff = q.postedWithinDays ? this.now().getTime() - q.postedWithinDays * 86_400_000 : 0;
    const results = await Promise.allSettled(this.boards.map((b) => b.searchJobs(q)));
    const items: JobResult[] = [];
    const seen = new Set<string>();
    const used = new Set<string>();
    let failures = 0;
    results.forEach((r, i) => {
      if (r.status === 'rejected') {
        failures++;
        this.logger?.warn({ board: this.boards[i]!.name, err: r.reason }, 'job board failed');
        return;
      }
      for (const job of r.value) {
        if (cutoff && job.postedAt && new Date(job.postedAt).getTime() < cutoff) continue;
        const key = `${job.title.trim().toLowerCase()}|${(job.company ?? '').trim().toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(job);
        used.add(this.boards[i]!.name);
      }
    });
    if (failures === this.boards.length && this.boards.length > 0) {
      throw new AppError('PROVIDER_ERROR', 'The job boards are unavailable right now. No usage was charged.');
    }
    items.sort((a, b) => (b.postedAt ?? '').localeCompare(a.postedAt ?? ''));
    return { items: items.slice(0, q.limit), attribution: this.boards.filter((b) => used.has(b.name)).map((b) => b.attribution) };
  }
}
