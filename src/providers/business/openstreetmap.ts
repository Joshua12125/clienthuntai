import { AppError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import type { BusinessResult, BusinessSearchProvider, BusinessSearchQuery } from '../types.js';

/**
 * OpenStreetMap business search: Nominatim turns the location into an area, then
 * an Overpass query finds named businesses of the requested type in it.
 *
 * Licence: OpenStreetMap data is open (ODbL). It may be stored, with the credit
 * "© OpenStreetMap contributors". The public Nominatim and Overpass servers are
 * donated and rate limited (Nominatim: max 1 request/second, identifying User-Agent);
 * for production volume use a commercial OSM host or your own instance via the URL settings.
 */
export const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
export const NOMINATIM_URL = 'https://nominatim.openstreetmap.org';

/** Industry words → OSM tag selectors. Matched against the user's industry text. */
export const INDUSTRY_TAGS: [RegExp, string[]][] = [
  [/dent/, ['amenity=dentist', 'healthcare=dentist']],
  [/clinic|medical|doctor|hospital|health/, ['amenity=clinic', 'amenity=doctors', 'healthcare=clinic']],
  [/pharm|chemist/, ['amenity=pharmacy']],
  [/restaurant|eatery|food/, ['amenity=restaurant', 'amenity=fast_food']],
  [/cafe|coffee/, ['amenity=cafe']],
  [/bar\b|pub|lounge/, ['amenity=bar', 'amenity=pub']],
  [/bak(e|ery)/, ['shop=bakery']],
  [/salon|hair|barber/, ['shop=hairdresser']],
  [/beauty|spa|nail/, ['shop=beauty']],
  [/gym|fitness/, ['leisure=fitness_centre']],
  [/hotel|lodg|guest/, ['tourism=hotel', 'tourism=guest_house']],
  [/law|attorney|solicitor/, ['office=lawyer']],
  [/account/, ['office=accountant']],
  [/real ?estate|realtor|property/, ['office=estate_agent']],
  [/insur/, ['office=insurance']],
  [/plumb/, ['craft=plumber']],
  [/electric/, ['craft=electrician']],
  [/roof/, ['craft=roofer']],
  [/carpent/, ['craft=carpenter']],
  [/clean/, ['shop=dry_cleaning', 'shop=laundry', 'craft=cleaning']],
  [/car (repair|mechanic)|auto ?repair|mechanic/, ['shop=car_repair']],
  [/car dealer|car sales/, ['shop=car']],
  [/car wash|detailing/, ['amenity=car_wash']],
  [/cloth|fashion|boutique/, ['shop=clothes', 'shop=boutique']],
  [/furniture/, ['shop=furniture']],
  [/electronics|phone/, ['shop=electronics', 'shop=mobile_phone']],
  [/jewel/, ['shop=jewelry']],
  [/florist|flower/, ['shop=florist']],
  [/school|tutor|academy/, ['amenity=school', 'amenity=college']],
  [/church/, ['amenity=place_of_worship']],
  [/vet/, ['amenity=veterinary']],
  [/optic/, ['shop=optician']],
  [/supermarket|grocer/, ['shop=supermarket', 'shop=convenience']],
  [/photograph/, ['shop=photo', 'craft=photographer']],
  [/event|wedding/, ['amenity=events_venue']],
];

const BUSINESS_KEYS = ['shop', 'amenity', 'office', 'craft', 'healthcare', 'tourism', 'leisure'];

export function tagsForIndustry(industry: string | undefined): string[] | null {
  if (!industry) return null;
  const text = industry.toLowerCase();
  for (const [re, tags] of INDUSTRY_TAGS) if (re.test(text)) return tags;
  return null;
}

/** Escapes user text for a regex inside an Overpass string literal. */
export const escapeOverpass = (s: string) =>
  s
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&') // regex metacharacters
    .replace(/\\/g, '\\\\') // backslashes for the string literal
    .replace(/"/g, '\\"');

export function buildOverpassQuery(q: BusinessSearchQuery, bbox: [number, number, number, number], max: number): string {
  const area = `(${bbox.join(',')})`;
  const tags = tagsForIndustry(q.industry);
  const words = [...(tags ? [] : q.industry ? [q.industry] : []), ...(q.keywords ?? [])].map((w) => w.trim()).filter(Boolean);
  const nameFilter = words.length ? `["name"~"${words.map(escapeOverpass).join('|')}",i]` : '["name"]';
  const parts = tags
    ? tags.map((t) => {
        const [k, v] = t.split('=');
        return `nwr["${k}"="${v}"]${nameFilter}${area};`;
      })
    : BUSINESS_KEYS.map((k) => `nwr["${k}"]${nameFilter}${area};`);
  return `[out:json][timeout:25];(${parts.join('')});out center tags ${Math.max(1, Math.min(200, max))};`;
}

type Json = Record<string, any>;

export class OpenStreetMapProvider implements BusinessSearchProvider {
  readonly name = 'openstreetmap';
  readonly attribution = '© OpenStreetMap contributors (ODbL)';
  readonly retention = 'store' as const;
  private lastNominatim = 0;
  private readonly geocodeCache = new Map<string, [number, number, number, number]>();

  constructor(
    private readonly opts: {
      contactEmail: string;
      userAgent: string;
      overpassUrl?: string;
      nominatimUrl?: string;
      timeoutMs?: number;
      logger?: Logger;
      /** Minimum gap between Nominatim calls (policy: 1 per second). */
      nominatimIntervalMs?: number;
    },
  ) {}

  private async fetchJson(url: string, init: RequestInit = {}): Promise<any> {
    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        headers: { 'User-Agent': this.opts.userAgent, Accept: 'application/json', ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 30_000),
      });
    } catch (err) {
      this.opts.logger?.error({ err }, 'openstreetmap request failed');
      throw new AppError('PROVIDER_ERROR', 'The map data service could not be reached. No usage was charged.');
    }
    if (!res.ok) {
      throw new AppError('PROVIDER_ERROR', res.status === 429 ? 'The map data service is busy. Please try again in a minute.' : 'The map data service returned an error.', {
        providerStatus: res.status,
      });
    }
    return res.json();
  }

  /** Location text → bounding box (south, west, north, east), capped to about 50 km across. */
  async geocode(location: string): Promise<[number, number, number, number]> {
    const key = location.trim().toLowerCase();
    const hit = this.geocodeCache.get(key);
    if (hit) return hit;
    const wait = this.lastNominatim + (this.opts.nominatimIntervalMs ?? 1100) - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastNominatim = Date.now();
    const params = new URLSearchParams({ q: location, format: 'jsonv2', limit: '1', email: this.opts.contactEmail });
    const results = (await this.fetchJson(`${(this.opts.nominatimUrl ?? NOMINATIM_URL).replace(/\/$/, '')}/search?${params}`)) as Json[];
    const first = results[0];
    if (!first?.boundingbox) throw new AppError('VALIDATION_ERROR', `Could not find the location "${location}"`);
    const [s, n, w, e] = (first.boundingbox as string[]).map(Number) as [number, number, number, number];
    const lat = Number(first.lat ?? (s + n) / 2);
    const lon = Number(first.lon ?? (w + e) / 2);
    const half = 0.25;
    const box: [number, number, number, number] = [Math.max(s, lat - half), Math.max(w, lon - half), Math.min(n, lat + half), Math.min(e, lon + half)];
    if (this.geocodeCache.size > 5000) this.geocodeCache.clear();
    this.geocodeCache.set(key, box);
    return box;
  }

  private map(el: Json, fallbackLocation?: string): BusinessResult | null {
    const t = (el['tags'] ?? {}) as Record<string, string>;
    if (!t['name'] || !['node', 'way', 'relation'].includes(el['type'])) return null;
    const rawSite = t['website'] ?? t['contact:website'] ?? t['url'];
    const website = rawSite ? (/^https?:\/\//i.test(rawSite) ? rawSite : `https://${rawSite}`) : undefined;
    const location = [t['addr:street'] && [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' '), t['addr:city'] ?? t['addr:suburb']].filter(Boolean).join(', ') || fallbackLocation;
    const typeKey = BUSINESS_KEYS.find((k) => t[k]);
    const phone = t['phone'] ?? t['contact:phone'];
    return {
      name: t['name'],
      sourceUrl: `https://www.openstreetmap.org/${el['type']}/${el['id']}`,
      provider: this.name,
      providerRef: `${el['type']}/${el['id']}`,
      retention: this.retention,
      ...(website ? { website } : {}),
      ...(location ? { location } : {}),
      ...(typeKey ? { category: t[typeKey]!.replace(/_/g, ' ') } : {}),
      ...(phone ? { phone } : {}),
    };
  }

  async searchBusinesses(q: BusinessSearchQuery): Promise<BusinessResult[]> {
    if (!q.location) throw new AppError('VALIDATION_ERROR', 'A location is needed to search map data');
    if (!q.industry && !(q.keywords ?? []).length) throw new AppError('VALIDATION_ERROR', 'Give an industry or keywords to search map data');
    const bbox = await this.geocode(q.location);
    const query = buildOverpassQuery(q, bbox, q.limit * 3);
    const res = (await this.fetchJson(this.opts.overpassUrl ?? OVERPASS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ data: query }).toString(),
    })) as Json;
    const items = ((res['elements'] as Json[] | undefined) ?? []).map((el) => this.map(el, q.location)).filter((x): x is BusinessResult => x !== null);
    return items.slice(0, q.limit);
  }
}
