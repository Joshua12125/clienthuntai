import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env.js';
import { CompositeJobSearch, HimalayasBoard, JobicyBoard, matchesTerms, RemoteOkBoard } from '../src/providers/jobs/boards.js';
import type { JobResult, JobSearchProvider } from '../src/providers/types.js';
import { ok, startHarness, type Harness } from './helpers.js';

/** TEST DOUBLES of the Himalayas, Remote OK and Jobicy public APIs (documented shapes only). */
const now = Math.floor(Date.now() / 1000);
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

class Boards {
  hits: Record<string, number> = {};
  queries: Record<string, string>[] = [];
  server?: http.Server;
  url = '';
  async start() {
    const app = express();
    app.use((req, _res, next) => {
      this.hits[req.path] = (this.hits[req.path] ?? 0) + 1;
      next();
    });
    app.get('/himalayas/search', (req, res) => {
      this.queries.push(req.query as Record<string, string>);
      res.json({
        jobs: [
          { title: 'Shopify Developer', companyName: 'Acme Store', applicationLink: 'https://himalayas.app/companies/acme/jobs/shopify-dev', pubDate: now - 3600, locationRestrictions: [], minSalary: 40000, maxSalary: 60000, excerpt: '<p>Build <b>Shopify</b> themes</p>' },
          { title: 'Old SEO Role', companyName: 'Past Co', applicationLink: 'https://himalayas.app/companies/past/jobs/seo', pubDate: now - 40 * 86400, locationRestrictions: ['US'] },
        ],
      });
    });
    app.get('/remoteok', (_req, res) =>
      res.json([
        { legal: 'API Terms of Service: Please link back to the URL on Remote OK and mention Remote OK as a source.' },
        { id: '1', position: 'Shopify Developer', company: 'Acme Store', tags: ['shopify', 'liquid'], url: 'https://remoteok.com/remote-jobs/1', date: daysAgo(1) }, // duplicate of Himalayas
        { id: '2', position: 'SEO Specialist', company: 'Rank Co', tags: ['seo', 'marketing'], url: 'https://remoteok.com/remote-jobs/2', date: daysAgo(2), salary_min: 30000, salary_max: 45000, location: 'Worldwide' },
        { id: '3', position: 'Seoul Office Manager', company: 'K Corp', tags: ['admin'], url: 'https://remoteok.com/remote-jobs/3', date: daysAgo(1) },
      ]),
    );
    app.get('/jobicy', (_req, res) =>
      res.json({
        jobs: [
          { id: 9, url: 'https://jobicy.com/jobs/9-shopify-expert', jobTitle: 'Shopify Expert', companyName: 'Cart Ltd', jobGeo: 'Anywhere', jobIndustry: ['Marketing'], pubDate: daysAgo(3), salaryMin: 2000, salaryMax: 3000, salaryCurrency: 'USD', salaryPeriod: 'month', jobExcerpt: 'Shopify Plus migrations' },
        ],
      }),
    );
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

let boards: Boards;
beforeAll(async () => {
  boards = await new Boards().start();
});
afterAll(async () => boards.stop());

describe('term matching', () => {
  it('matches whole words only', () => {
    expect(matchesTerms('SEO Specialist', ['seo'])).toBe(true);
    expect(matchesTerms('Seoul Office Manager', ['seo'])).toBe(false);
    expect(matchesTerms('React/Node developer', ['node'])).toBe(true);
    expect(matchesTerms('C++ engineer', ['c++'])).toBe(true);
  });
});

describe('individual boards', () => {
  const ua = 'ClientHuntBot/test';
  it('Himalayas: searches with the documented parameters and links to applicationLink', async () => {
    const b = new HimalayasBoard({ userAgent: ua, url: `${boards.url}/himalayas/search` });
    const jobs = await b.searchJobs({ skills: ['shopify'], keywords: ['theme'], limit: 10 });
    expect(boards.queries.at(-1)).toMatchObject({ q: 'shopify theme', sort: 'recent', page: '1' });
    expect(jobs[0]).toMatchObject({ title: 'Shopify Developer', platform: 'Himalayas', url: 'https://himalayas.app/companies/acme/jobs/shopify-dev', company: 'Acme Store', location: 'Worldwide', budget: '40,000–60,000', snippet: 'Build Shopify themes' });
  });

  it('Remote OK: skips the legal notice, filters locally and fetches the feed at most hourly', async () => {
    const b = new RemoteOkBoard({ userAgent: ua, url: `${boards.url}/remoteok` });
    const before = boards.hits['/remoteok'] ?? 0;
    const seo = await b.searchJobs({ skills: ['seo'], limit: 10 });
    expect(seo.map((j) => j.title)).toEqual(['SEO Specialist']);
    expect(seo[0]).toMatchObject({ url: 'https://remoteok.com/remote-jobs/2', platform: 'Remote OK', budget: 'USD 30,000–45,000' });
    await b.searchJobs({ skills: ['shopify'], limit: 10 });
    expect((boards.hits['/remoteok'] ?? 0) - before).toBe(1);
  });

  it('Jobicy: keeps the canonical job URL and pay period', async () => {
    const b = new JobicyBoard({ userAgent: ua, url: `${boards.url}/jobicy` });
    const jobs = await b.searchJobs({ skills: ['shopify'], limit: 10 });
    expect(jobs[0]).toMatchObject({ url: 'https://jobicy.com/jobs/9-shopify-expert', budget: 'USD 2,000–3,000 per month', location: 'Anywhere' });
  });
});

describe('combined job search', () => {
  const failing: JobSearchProvider = { name: 'down', attribution: 'Down board', async searchJobs(): Promise<JobResult[]> { throw new Error('boom'); } };

  it('merges boards, drops old and duplicate jobs, sorts newest first, credits boards used', async () => {
    const c = new CompositeJobSearch([
      new HimalayasBoard({ userAgent: 't', url: `${boards.url}/himalayas/search` }),
      new RemoteOkBoard({ userAgent: 't', url: `${boards.url}/remoteok` }),
      new JobicyBoard({ userAgent: 't', url: `${boards.url}/jobicy` }),
      failing,
    ]);
    const r = await c.search({ skills: ['shopify', 'seo'], postedWithinDays: 14, limit: 10 });
    expect(r.items.map((j) => `${j.platform}: ${j.title}`)).toEqual(['Himalayas: Shopify Developer', 'Remote OK: SEO Specialist', 'Jobicy: Shopify Expert']);
    expect(r.attribution).toEqual(['Jobs from Himalayas (himalayas.app)', 'Jobs from Remote OK (remoteok.com)', 'Jobs from Jobicy (jobicy.com)']);
  });

  it('fails cleanly only when every board fails', async () => {
    await expect(new CompositeJobSearch([failing]).search({ skills: ['x'], limit: 5 })).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  });

  it('rejects unknown boards in config', () => {
    expect(() => loadConfig({ AUTH_MODE: 'dev', JOB_SEARCH_PROVIDERS: 'remotive' })).toThrow();
    expect(loadConfig({ AUTH_MODE: 'dev', JOB_SEARCH_PROVIDERS: 'himalayas,remoteok,jobicy' }).JOB_SEARCH_PROVIDERS).toHaveLength(3);
  });
});

describe('search_freelance_jobs end to end', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({
      config: {
        JOB_SEARCH_PROVIDERS: 'himalayas,remoteok,jobicy',
        HIMALAYAS_API_URL: `${boards.url}/himalayas/search`,
        REMOTEOK_API_URL: `${boards.url}/remoteok`,
        JOBICY_API_URL: `${boards.url}/jobicy`,
      },
    });
  });
  afterAll(async () => h.close());

  it('is listed once boards are configured and returns linked, credited jobs', async () => {
    const { tools } = await (await h.client('free')).listTools();
    expect(tools.map((t) => t.name)).toContain('search_freelance_jobs');
    const r = ok<{ results: { title: string; url: string; platform: string }[]; attribution: string[] }>(
      await h.call('free', 'search_freelance_jobs', { skills: ['shopify'], posted_within_days: 14 }),
    );
    expect(r.results.length).toBeGreaterThan(0);
    expect(r.results.every((j) => j.url.startsWith('https://'))).toBe(true);
    expect(r.attribution.length).toBeGreaterThan(0);
  });
});
