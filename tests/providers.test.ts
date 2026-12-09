import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env.js';
import { CompositeBusinessSearch } from '../src/providers/business/composite.js';
import { buildOverpassQuery, escapeOverpass, OpenStreetMapProvider, tagsForIndustry } from '../src/providers/business/openstreetmap.js';
import type { BusinessResult, BusinessSearchProvider } from '../src/providers/types.js';
import { ok, startHarness, TOKENS, type Harness } from './helpers.js';

/**
 * TEST DOUBLES of Foursquare Places, Nominatim and Overpass, following their
 * documented request/response shapes. They let the adapters be tested without
 * network access; they are not a substitute for testing with real keys.
 */
class FakeData {
  requests: { path: string; headers: http.IncomingHttpHeaders; query: Record<string, string>; body?: string }[] = [];
  failDetails = new Set<string>();
  places: Record<string, any> = {
    fsq1: { fsq_place_id: 'fsq1', name: 'Lekki Smiles Dental', location: { formatted_address: '12 Admiralty Way, Lekki, Lagos' }, categories: [{ name: 'Dentist' }], website: 'https://lekkismiles.test', tel: '+234 800 000 0001' },
    fsq2: { fsq_place_id: 'fsq2', name: 'Bright Teeth Clinic', location: { locality: 'Ikeja', country: 'NG' }, categories: [{ name: 'Dentist' }] },
  };
  overpassElements: any[] = [
    { type: 'node', id: 101, tags: { name: 'Lekki Smiles Dental', amenity: 'dentist', website: 'lekkismiles.test' } }, // duplicate of fsq1 by domain
    { type: 'way', id: 202, tags: { name: 'Yaba Family Dentistry', amenity: 'dentist', 'addr:street': 'Herbert Macaulay Way', 'addr:housenumber': '5', 'addr:city': 'Lagos', phone: '+234 800 000 0002' } },
    { type: 'node', id: 303, tags: { amenity: 'dentist' } }, // no name: dropped
  ];
  server?: http.Server;
  url = '';

  async start() {
    const app = express();
    app.use(express.urlencoded({ extended: false }));
    app.use((req, _res, next) => {
      this.requests.push({ path: req.path, headers: req.headers, query: req.query as Record<string, string>, ...(req.body?.data ? { body: req.body.data } : {}) });
      next();
    });
    app.get('/places/search', (_req, res) => res.json({ results: Object.values(this.places) }));
    app.get('/places/:id', (req, res) => {
      if (this.failDetails.has(req.params.id)) return res.status(500).json({ message: 'boom' });
      const p = this.places[req.params.id];
      return p ? res.json(p) : res.status(404).json({ message: 'not found' });
    });
    app.get('/search', (req, res) =>
      req.query['q'] === 'Nowhere' ? res.json([]) : res.json([{ lat: '6.45', lon: '3.39', boundingbox: ['6.0', '7.0', '3.0', '4.0'] }]),
    );
    app.post('/api/interpreter', (_req, res) => res.json({ elements: this.overpassElements }));
    this.server = await new Promise<http.Server>((r) => {
      const s = app.listen(0, '127.0.0.1', () => r(s));
    });
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }
  stop() {
    return new Promise<void>((r) => this.server?.close(() => r()));
  }
}

describe('OpenStreetMap query building', () => {
  it('maps common industries to OSM tags', () => {
    expect(tagsForIndustry('Dental clinics')).toEqual(['amenity=dentist', 'healthcare=dentist']);
    expect(tagsForIndustry('hair salons')).toEqual(['shop=hairdresser']);
    expect(tagsForIndustry('roofing companies')).toEqual(['craft=roofer']);
    expect(tagsForIndustry('quantum consultancies')).toBeNull();
  });

  it('builds a bounded Overpass query and escapes user text', () => {
    const q = buildOverpassQuery({ services: ['seo'], industry: 'dentists', limit: 10 }, [6.2, 3.1, 6.7, 3.6], 30);
    expect(q).toBe('[out:json][timeout:25];(nwr["amenity"="dentist"]["name"](6.2,3.1,6.7,3.6);nwr["healthcare"="dentist"]["name"](6.2,3.1,6.7,3.6););out center tags 30;');
    const free = buildOverpassQuery({ services: ['seo'], industry: 'Quantum "labs".', limit: 5 }, [1, 2, 3, 4], 15);
    expect(free).toContain('nwr["office"]["name"~"Quantum \\"labs\\"\\\\.",i](1,2,3,4);');
    expect(escapeOverpass('a.b')).toBe('a\\\\.b');
  });
});

describe('provider configuration', () => {
  it('requires a key for Foursquare and a contact email for OpenStreetMap', () => {
    expect(() => loadConfig({ AUTH_MODE: 'dev', BUSINESS_SEARCH_PROVIDERS: 'foursquare' })).toThrow(/FOURSQUARE_API_KEY/);
    expect(() => loadConfig({ AUTH_MODE: 'dev', BUSINESS_SEARCH_PROVIDERS: 'openstreetmap' })).toThrow(/OSM_CONTACT_EMAIL/);
    expect(() => loadConfig({ AUTH_MODE: 'dev', BUSINESS_SEARCH_PROVIDERS: 'apollo' })).toThrow();
  });
});

describe('composite search', () => {
  const fake = (name: string, items: Partial<BusinessResult>[], fail = false): BusinessSearchProvider => ({
    name,
    attribution: `${name} credit`,
    retention: 'store',
    async searchBusinesses() {
      if (fail) throw new Error('down');
      return items.map((i, n) => ({ name: `B${n}`, sourceUrl: `https://${name}.test/${n}`, provider: name, providerRef: `${n}`, retention: 'store', ...i }) as BusinessResult);
    },
  });

  it('fills from the next provider, removes duplicates and credits only providers used', async () => {
    const c = new CompositeBusinessSearch([
      fake('a', [{ name: 'Alpha', website: 'https://www.alpha.test' }]),
      fake('b', [{ name: 'Alpha Ltd', website: 'alpha.test/about' }, { name: 'Beta' }]),
      fake('c', [{ name: 'Gamma' }]),
    ]);
    const r = await c.search({ services: ['seo'], limit: 2 });
    expect(r.items.map((i) => i.name)).toEqual(['Alpha', 'Beta']);
    expect(r.attribution).toEqual(['a credit', 'b credit']);
  });

  it('skips a failing provider, and fails cleanly when all fail', async () => {
    const ok1 = new CompositeBusinessSearch([fake('a', [], true), fake('b', [{ name: 'Beta' }])]);
    expect((await ok1.search({ services: ['seo'], limit: 5 })).items).toHaveLength(1);
    const bad = new CompositeBusinessSearch([fake('a', [], true)]);
    await expect(bad.search({ services: ['seo'], limit: 5 })).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  });
});

let data: FakeData;
let h: Harness;
beforeAll(async () => {
  data = await new FakeData().start();
  h = await startHarness({
    config: {
      BUSINESS_SEARCH_PROVIDERS: 'foursquare,openstreetmap',
      FOURSQUARE_API_KEY: 'fsq-test-key',
      FOURSQUARE_BASE_URL: data.url,
      OSM_OVERPASS_URL: `${data.url}/api/interpreter`,
      OSM_NOMINATIM_URL: data.url,
      OSM_CONTACT_EMAIL: 'ops@clienthunt.test',
    },
  });
  await h.setPlan('pro', 'pro');
});
afterAll(async () => {
  await h.close();
  await data.stop();
});

describe('business search with Foursquare and OpenStreetMap', () => {
  type Out = { searchId: string; results: { resultId: string; name: string; provider: string; sourceUrl: string; website?: string; phone?: string; location?: string }[]; attribution: string[] };

  it('lists search_businesses once a provider is configured (job search stays hidden)', async () => {
    const { tools } = await (await h.client('pro')).listTools();
    const names = tools.map((t) => t.name);
    expect(names).toContain('search_businesses');
    expect(names).toContain('create_opportunity_search');
    expect(names).not.toContain('search_freelance_jobs');
  });

  it('calls Foursquare with the documented headers and parameters', async () => {
    data.requests = [];
    const r = ok<Out>(await h.call('pro', 'search_businesses', { services: ['web_design'], industry: 'dentists', location: 'Lagos', limit: 2 }));
    const fsq = data.requests.find((x) => x.path === '/places/search')!;
    expect(fsq.headers['authorization']).toBe('Bearer fsq-test-key');
    expect(fsq.headers['x-places-api-version']).toBe('2025-06-17');
    expect(fsq.query).toMatchObject({ query: 'dentists', near: 'Lagos', limit: '2' });
    expect(fsq.query['fields']).toContain('website');
    expect(r.results[0]).toMatchObject({ name: 'Lekki Smiles Dental', provider: 'foursquare', sourceUrl: 'https://foursquare.com/v/fsq1', website: 'https://lekkismiles.test', phone: '+234 800 000 0001' });
    expect(r.attribution).toEqual(['Places data from Foursquare']);
  });

  it('stores only Foursquare IDs and re-reads details when the search is opened', async () => {
    const r = ok<Out>(await h.call('pro', 'search_businesses', { services: ['seo'], industry: 'dentists', location: 'Lagos', limit: 2 }));
    const stored = await h.deps.repos.searches.get(TOKENS.pro.userId, r.searchId);
    expect(stored!.results.every((x) => 'stub' in x && !('name' in x))).toBe(true);
    data.requests = [];
    const page = ok<{ businesses: Out['results']; unavailable: number; attribution: string[] }>(await h.call('pro', 'get_search_results', { search_id: r.searchId }));
    expect(page.businesses.map((b) => b.name)).toEqual(['Lekki Smiles Dental', 'Bright Teeth Clinic']);
    expect(page.businesses[0]!.resultId).toBe(r.results[0]!.resultId);
    expect(data.requests.filter((x) => x.path.startsWith('/places/fsq'))).toHaveLength(2);
    data.failDetails.add('fsq2');
    const partial = ok<{ businesses: unknown[]; unavailable: number }>(await h.call('pro', 'get_search_results', { search_id: r.searchId }));
    expect(partial).toMatchObject({ unavailable: 1 });
    data.failDetails.clear();
  });

  it('saves a prospect from an ID-only result using fresh details', async () => {
    const r = ok<Out>(await h.call('pro', 'search_businesses', { services: ['seo'], industry: 'dentists', location: 'Lagos', limit: 1 }));
    const saved = ok<{ prospect: { businessName: string; website: string } }>(
      await h.call('pro', 'save_prospect', { from_search: { search_id: r.searchId, result_id: r.results[0]!.resultId } }),
    );
    expect(saved.prospect).toMatchObject({ businessName: 'Lekki Smiles Dental', website: 'https://lekkismiles.test' });
  });

  it('fills the rest from OpenStreetMap, without duplicates, and stores OSM data with its credit', async () => {
    data.requests = [];
    const r = ok<Out>(await h.call('pro', 'search_businesses', { services: ['seo'], industry: 'dentists', location: 'Lagos', limit: 5 }));
    expect(r.results.map((x) => x.name)).toEqual(['Lekki Smiles Dental', 'Bright Teeth Clinic', 'Yaba Family Dentistry']);
    const osm = r.results[2]!;
    expect(osm).toMatchObject({ provider: 'openstreetmap', sourceUrl: 'https://www.openstreetmap.org/way/202', location: '5 Herbert Macaulay Way, Lagos', phone: '+234 800 000 0002' });
    expect(r.attribution).toEqual(['Places data from Foursquare', '© OpenStreetMap contributors (ODbL)']);
    const nominatim = data.requests.find((x) => x.path === '/search')!;
    expect(nominatim.query).toMatchObject({ q: 'Lagos', format: 'jsonv2', email: 'ops@clienthunt.test' });
    expect(nominatim.headers['user-agent']).toMatch(/ClientHuntBot/);
    expect(data.requests.find((x) => x.path === '/api/interpreter')!.body).toContain('nwr["amenity"="dentist"]');
    const stored = await h.deps.repos.searches.get(TOKENS.pro.userId, r.searchId);
    expect(stored!.results.filter((x) => 'name' in x).map((x: any) => x.name)).toEqual(['Yaba Family Dentistry']);
  });

  it('reports an unknown location clearly', async () => {
    const osmOnly = new OpenStreetMapProvider({ contactEmail: 'a@b.test', userAgent: 'test', nominatimUrl: data.url, overpassUrl: `${data.url}/api/interpreter` });
    await expect(osmOnly.searchBusinesses({ services: ['seo'], industry: 'dentist', location: 'Nowhere', limit: 3 })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('spaces Nominatim requests and caches geocoded locations', async () => {
    const osm = new OpenStreetMapProvider({ contactEmail: 'a@b.test', userAgent: 'test', nominatimUrl: data.url, overpassUrl: `${data.url}/api/interpreter`, nominatimIntervalMs: 250 });
    data.requests = [];
    const t0 = Date.now();
    await osm.geocode('Abuja');
    await osm.geocode('Ibadan');
    await osm.geocode('abuja ');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(240);
    expect(data.requests.filter((x) => x.path === '/search')).toHaveLength(2);
  });

});
