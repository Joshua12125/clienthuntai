import { AppError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import type { BusinessResult, BusinessSearchProvider, BusinessSearchQuery } from '../types.js';

/**
 * Foursquare Places API (self-service licence lets you integrate Places Data
 * into your own service and display it, with attribution).
 *
 * Data retention: on pay-as-you-go, only fsq_place_id may be cached; every other
 * attribute must be fetched fresh. So results are marked `ids_only`: ClientHunt
 * stores the ID and re-reads details when a saved search is opened.
 * Docs: https://docs.foursquare.com/fsq-developers-places/reference/place-search
 */
export const FOURSQUARE_BASE_URL = 'https://places-api.foursquare.com';
const FIELDS = 'fsq_place_id,name,location,categories,website,tel';

type Json = Record<string, any>;

export class FoursquareProvider implements BusinessSearchProvider {
  readonly name = 'foursquare';
  readonly attribution = 'Places data from Foursquare';
  readonly retention = 'ids_only' as const;

  constructor(
    private readonly opts: { apiKey: string; apiVersion: string; baseUrl?: string; timeoutMs?: number; logger?: Logger },
  ) {}

  private async get(path: string): Promise<Json> {
    let res: Response;
    try {
      res = await fetch(`${(this.opts.baseUrl ?? FOURSQUARE_BASE_URL).replace(/\/$/, '')}${path}`, {
        headers: { Authorization: `Bearer ${this.opts.apiKey}`, 'X-Places-Api-Version': this.opts.apiVersion, Accept: 'application/json' },
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15_000),
      });
    } catch (err) {
      this.opts.logger?.error({ err }, 'foursquare request failed');
      throw new AppError('PROVIDER_ERROR', 'The business search provider could not be reached. No usage was charged.');
    }
    if (!res.ok) {
      this.opts.logger?.error({ status: res.status, path: path.split('?')[0] }, 'foursquare request rejected');
      throw new AppError('PROVIDER_ERROR', 'The business search provider returned an error. No usage was charged.', { providerStatus: res.status });
    }
    return (await res.json()) as Json;
  }

  private map(p: Json): BusinessResult | null {
    const id = typeof p['fsq_place_id'] === 'string' ? p['fsq_place_id'] : typeof p['fsq_id'] === 'string' ? p['fsq_id'] : null;
    if (!id || typeof p['name'] !== 'string') return null;
    const loc = (p['location'] ?? {}) as Json;
    const location = typeof loc['formatted_address'] === 'string' ? loc['formatted_address'] : [loc['locality'], loc['country']].filter(Boolean).join(', ') || undefined;
    const category = Array.isArray(p['categories']) && p['categories'][0]?.name ? String(p['categories'][0].name) : undefined;
    return {
      name: p['name'],
      sourceUrl: `https://foursquare.com/v/${encodeURIComponent(id)}`,
      provider: this.name,
      providerRef: id,
      retention: this.retention,
      ...(typeof p['website'] === 'string' && p['website'] ? { website: p['website'] } : {}),
      ...(location ? { location } : {}),
      ...(category ? { category } : {}),
      ...(typeof p['tel'] === 'string' && p['tel'] ? { phone: p['tel'] } : {}),
    };
  }

  async searchBusinesses(q: BusinessSearchQuery): Promise<BusinessResult[]> {
    const query = [q.industry, ...(q.keywords ?? [])].filter(Boolean).join(' ').trim();
    const params = new URLSearchParams({ fields: FIELDS, limit: String(Math.min(50, Math.max(1, q.limit))) });
    if (query) params.set('query', query);
    if (q.location) params.set('near', q.location);
    if (!query && !q.location) throw new AppError('VALIDATION_ERROR', 'Give an industry, keywords or a location to search for businesses');
    const res = await this.get(`/places/search?${params}`);
    return ((res['results'] as Json[] | undefined) ?? []).map((p) => this.map(p)).filter((x): x is BusinessResult => x !== null);
  }

  async getByRefs(refs: string[]): Promise<BusinessResult[]> {
    const out: BusinessResult[] = [];
    for (const ref of refs.slice(0, 50)) {
      try {
        const p = this.map(await this.get(`/places/${encodeURIComponent(ref)}?fields=${FIELDS}`));
        if (p) out.push(p);
      } catch (e) {
        this.opts.logger?.warn({ ref, err: e }, 'foursquare detail fetch failed');
      }
    }
    return out;
  }
}
