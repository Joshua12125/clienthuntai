import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CompositeBusinessSearch } from '../src/providers/business/composite.js';
import { CompositeJobSearch } from '../src/providers/jobs/boards.js';
import { isPrivateAddress, SafeWebFetcher } from '../src/providers/website/safeFetcher.js';
import {
  CONTACT_PAGE_HTML,
  errorOf,
  FixtureBusinessSearch,
  FixtureJobSearch,
  ok,
  startHarness,
  startSite,
  STRONG_SITE_HTML,
  WEAK_SITE_HTML,
  type Harness,
} from './helpers.js';

type Finding = { id: string; kind: string; category: string; summary: string; sourceUrl: string; evidence: string };
type Contact = { type: string; value: string; mailboxKind?: string; sourceUrl: string; verification?: { status: string } };

let h: Harness;
let site: Awaited<ReturnType<typeof startSite>>;
const fixtureSearch = new FixtureBusinessSearch();

beforeAll(async () => {
  h = await startHarness({ providers: { businessSearch: new CompositeBusinessSearch([fixtureSearch]), jobSearch: new CompositeJobSearch([new FixtureJobSearch()]) } });
  site = await startSite({ '/': WEAK_SITE_HTML, '/contact': CONTACT_PAGE_HTML });
  await h.setPlan('pro', 'pro');
  await h.setPlan('premium', 'premium');
});
afterAll(async () => {
  await h.close();
  await site.close();
});

describe('end-to-end prospect workflow (local test site)', () => {
  let prospectId: string;

  it('saves a prospect and detects duplicates by domain', async () => {
    const a = ok<{ duplicate: boolean; prospect: { id: string; status: string } }>(
      await h.call('pro', 'save_prospect', { business_name: "Joe's Plumbing", website: site.url, tags: ['plumbers'] }),
    );
    expect(a.duplicate).toBe(false);
    prospectId = a.prospect.id;
    const b = ok<{ duplicate: boolean; prospect: { id: string } }>(await h.call('pro', 'save_prospect', { business_name: 'Joe Plumbing Ltd', website: `${site.url}/contact` }));
    expect(b.duplicate).toBe(true);
    expect(b.prospect.id).toBe(prospectId);
  });

  it('finds evidence-backed pain points, each with a source URL', async () => {
    const r = ok<{ findings: Finding[] }>(await h.call('pro', 'analyze_business_pain_points', { prospect_id: prospectId }));
    const summaries = r.findings.map((f) => f.summary).join('\n');
    expect(summaries).toMatch(/not served over HTTPS/);
    expect(summaries).toMatch(/No mobile viewport/);
    expect(summaries).toMatch(/no meta description/);
    expect(summaries).toMatch(/copyright year is 2019/);
    expect(summaries).toMatch(/images have no alt text/);
    expect(summaries).toMatch(/No common analytics/);
    for (const f of r.findings) {
      expect(f.sourceUrl.startsWith(site.url)).toBe(true);
      expect(f.evidence.length).toBeGreaterThan(5);
    }
  });

  it('does not report problems a well-built page does not have', async () => {
    const good = await startSite({ '/': STRONG_SITE_HTML });
    try {
      const r = ok<{ findings: Finding[] }>(await h.call('pro', 'analyze_business_pain_points', { url: good.url }));
      const text = r.findings.map((f) => f.summary).join('\n');
      for (const absent of [/viewport/, /meta description/, /analytics/, /copyright/, /H1/, /social profiles/, /alt text/, /very little text/]) {
        expect(text).not.toMatch(absent);
      }
    } finally {
      await good.close();
    }
  });

  it('finds public contacts on the contact page and leaves out personal email addresses', async () => {
    const r = ok<{ contacts: Contact[]; pagesChecked: string[]; personalEmailsOmitted: number }>(
      await h.call('pro', 'find_business_contacts', { prospect_id: prospectId }),
    );
    expect(r.pagesChecked).toContain(`${site.url}/contact`);
    const byValue = Object.fromEntries(r.contacts.map((c) => [c.value, c]));
    expect(byValue['info@joesplumbing.test']?.mailboxKind).toBe('role');
    expect(byValue['joe.smith@joesplumbing.test']).toBeUndefined();
    expect(r.personalEmailsOmitted).toBe(1);
    expect(byValue['+15550102030']?.type).toBe('phone');
    expect(r.contacts.some((c) => c.type === 'contact_form')).toBe(true);
    expect(r.contacts.some((c) => c.type === 'social_profile' && c.value.includes('facebook.com/joesplumbing'))).toBe(true);
    for (const c of r.contacts) expect(c.sourceUrl.startsWith(site.url)).toBe(true);
  });

  it('verifies saved emails by MX and says what that does and does not prove', async () => {
    const r = ok<{ results: { email: string; status: string; note: string }[] }>(await h.call('pro', 'verify_business_contacts', { prospect_id: prospectId }));
    const info = r.results.find((x) => x.email === 'info@joesplumbing.test')!;
    expect(info.status).toBe('mail_server_found');
    expect(info.note).toMatch(/mailbox was not checked/);
    const bad = ok<{ results: { status: string }[] }>(await h.call('pro', 'verify_business_contacts', { emails: ['x@nomail.test', 'not-an-email'] }));
    expect(bad.results.map((x) => x.status).sort()).toEqual(['no_mail_server', 'syntax_invalid']);
  });

  it('scores the prospect with an explained breakdown', async () => {
    const r = ok<{ score: number; grade: string; insufficientEvidence: boolean; breakdown: { component: string; points: number; reasons: unknown[] }[] }>(
      await h.call('pro', 'score_opportunity', { prospect_id: prospectId, freelancer_services: ['web_design', 'seo'] }),
    );
    expect(r.score).toBeGreaterThan(50);
    expect(r.insufficientEvidence).toBe(false);
    expect(r.breakdown.reduce((s, b) => s + b.points, 0)).toBe(r.score);
    expect(r.breakdown.every((b) => b.reasons.length > 0)).toBe(true);
  });

  let findingIds: string[] = [];
  it('builds a grounded outreach brief, never a sent message', async () => {
    const r = ok<{ mode: string; draft: null; groundedFacts: { findingId: string; sourceUrl: string }[]; suggestedRecipient: { value: string }; writingRules: string[] }>(
      await h.call('pro', 'generate_outreach', {
        prospect_id: prospectId,
        freelancer: { name: 'Joshy', services: ['web_design', 'seo'], offer: 'free 15-minute site review' },
      }),
    );
    expect(r.mode).toBe('host_composed');
    expect(r.draft).toBeNull();
    expect(r.suggestedRecipient.value).toBe('info@joesplumbing.test');
    expect(r.groundedFacts.length).toBeGreaterThan(0);
    expect(r.writingRules.join(' ')).toMatch(/must not be sent automatically/);
    findingIds = r.groundedFacts.slice(0, 2).map((f) => f.findingId);
  });

  let draftId: string;
  it('saves a draft pending user review and rejects foreign finding ids', async () => {
    const bad = await h.call('pro', 'save_outreach_draft', {
      prospect_id: prospectId,
      channel: 'email',
      body: 'Hello there, I noticed a few things on your site.',
      grounded_finding_ids: ['00000000-0000-4000-8000-000000000000'],
    });
    expect(errorOf(bad).code).toBe('VALIDATION_ERROR');
    const r = ok<{ draftId: string; status: string }>(
      await h.call('pro', 'save_outreach_draft', {
        prospect_id: prospectId,
        channel: 'email',
        subject: 'Quick idea for your website',
        body: 'Hi Joe, I noticed your site is not on HTTPS and has no mobile viewport...',
        grounded_finding_ids: findingIds,
      }),
    );
    expect(r.status).toBe('draft_pending_user_review');
    draftId = r.draftId;
  });

  it('records outreach events and moves the prospect through stages', async () => {
    const sent = ok<{ prospectStatus: string }>(await h.call('pro', 'record_outreach_event', { prospect_id: prospectId, draft_id: draftId, event_type: 'sent_manually' }));
    expect(sent.prospectStatus).toBe('contacted');
    const replied = ok<{ prospectStatus: string }>(await h.call('pro', 'record_outreach_event', { prospect_id: prospectId, event_type: 'replied', note: 'Wants a quote' }));
    expect(replied.prospectStatus).toBe('replied');
  });

  it('lists prospects with details and exports CSV with sources', async () => {
    const list = ok<{ prospects: { id: string; findings?: Finding[]; status: string }[] }>(
      await h.call('pro', 'list_saved_prospects', { include_details: true, status: 'replied' }),
    );
    expect(list.prospects.map((p) => p.id)).toContain(prospectId);
    expect(list.prospects[0]!.findings!.length).toBeGreaterThan(0);
    const exp = ok<{ csv: string; rowCount: number; mimeType: string }>(await h.call('pro', 'export_prospects', { prospect_ids: [prospectId] }));
    expect(exp.rowCount).toBe(1);
    expect(exp.csv.split('\r\n')[0]).toMatch(/^"business_name","website"/);
    expect(exp.csv).toContain('info@joesplumbing.test');
    expect(exp.csv).toContain(site.url);
  });
});

describe('discovery pipeline (test fixture provider, not a real integration)', () => {
  it('search_businesses returns only results with a valid source URL', async () => {
    const r = ok<{ searchId: string; results: { name: string; sourceUrl: string; resultId: string }[] }>(
      await h.call('pro', 'search_businesses', { services: ['web_design'], location: 'Lagos', limit: 5 }),
    );
    expect(r.results.map((x) => x.name)).toEqual(['Fixture Bakery', 'Fixture Dental']);
    const saved = ok<{ prospect: { businessName: string; website: string } }>(
      await h.call('pro', 'save_prospect', { from_search: { search_id: r.searchId, result_id: r.results[0]!.resultId } }),
    );
    expect(saved.prospect).toMatchObject({ businessName: 'Fixture Bakery', website: 'https://bakery.example' });
  });

  it('caps results at the plan maximum', async () => {
    const r = ok<{ capped: boolean }>(await h.call('free', 'search_businesses', { services: ['seo'], limit: 50 }));
    expect(r.capped).toBe(true);
  });

  it('runs a background search to completion for Premium', async () => {
    const created = ok<{ searchId: string; status: string }>(
      await h.call('premium', 'create_opportunity_search', { kind: 'businesses', business_query: { services: ['seo'], limit: 10 } }),
    );
    expect(created.status).toBe('queued');
    await h.deps.jobs.drain();
    const status = ok<{ status: string; resultCount: number }>(await h.call('premium', 'get_search_status', { search_id: created.searchId }));
    expect(status).toMatchObject({ status: 'completed', resultCount: 2 });
    const results = ok<{ businesses: unknown[]; jobs: unknown[] }>(await h.call('premium', 'get_search_results', { search_id: created.searchId }));
    expect(results.businesses).toHaveLength(2);
    expect(errorOf(await h.call('pro', 'get_search_status', { search_id: created.searchId })).code).toBe('NOT_FOUND');
  });

  it('refunds the search credit when a background search fails', async () => {
    fixtureSearch.fail = true;
    try {
      const before = ok<{ usage: { searches: { used: number } } }>(await h.call('premium', 'get_account_usage')).usage.searches.used;
      const created = ok<{ searchId: string }>(
        await h.call('premium', 'create_opportunity_search', { kind: 'businesses', business_query: { services: ['seo'] } }),
      );
      await h.deps.jobs.drain();
      const status = ok<{ status: string; error: { code: string } }>(await h.call('premium', 'get_search_status', { search_id: created.searchId }));
      expect(status.status).toBe('failed');
      expect(status.error.code).toBe('PROVIDER_ERROR');
      const after = ok<{ usage: { searches: { used: number } } }>(await h.call('premium', 'get_account_usage')).usage.searches.used;
      expect(after).toBe(before);
    } finally {
      fixtureSearch.fail = false;
    }
  });

  it('searches freelance jobs through the provider interface', async () => {
    const r = ok<{ results: { url: string }[] }>(await h.call('pro', 'search_freelance_jobs', { skills: ['shopify'] }));
    expect(r.results[0]!.url).toBe('https://jobs.example/1');
  });
});

describe('crawler safety (SSRF and robots)', () => {
  it('classifies private and public addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1', '100.64.0.1']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it('blocks internal targets when private networks are not allowed', async () => {
    const f = new SafeWebFetcher({ userAgent: 'test', timeoutMs: 2000, maxBytes: 10000, allowPrivateNetworks: false });
    await expect(f.fetchPage('http://127.0.0.1/')).rejects.toMatchObject({ code: 'FETCH_BLOCKED' });
    await expect(f.fetchPage('http://169.254.169.254/latest/meta-data')).rejects.toMatchObject({ code: 'FETCH_BLOCKED' });
    await expect(f.fetchPage('http://localhost/')).rejects.toMatchObject({ code: 'FETCH_BLOCKED' });
    await expect(f.fetchPage('http://example.com:8080/')).rejects.toMatchObject({ code: 'FETCH_BLOCKED' });
    await expect(f.fetchPage('http://user:pass@example.com/')).rejects.toMatchObject({ code: 'FETCH_BLOCKED' });
    await expect(f.fetchPage('file:///etc/passwd')).rejects.toMatchObject({ code: 'FETCH_BLOCKED' });
  });

  it('caps response size', async () => {
    const big = await startSite({ '/': `<html><body>${'x'.repeat(50_000)}</body></html>` });
    try {
      const f = new SafeWebFetcher({ userAgent: 'test', timeoutMs: 2000, maxBytes: 10_000, allowPrivateNetworks: true });
      const page = await f.fetchPage(big.url);
      expect(page.truncated).toBe(true);
      expect(Buffer.byteLength(page.html)).toBeLessThanOrEqual(10_000);
    } finally {
      await big.close();
    }
  });

  it('honours robots.txt for our user agent', async () => {
    const s = await startSite({ '/': '<html></html>', '/private': '<html></html>' }, 'User-agent: ClientHuntBot\nDisallow: /private\n');
    try {
      const f = new SafeWebFetcher({ userAgent: 'ClientHuntBot/0.2', timeoutMs: 2000, maxBytes: 10_000, allowPrivateNetworks: true });
      await expect(f.fetchPage(`${s.url}/`)).resolves.toBeTruthy();
      await expect(f.fetchPage(`${s.url}/private`)).rejects.toMatchObject({ code: 'ROBOTS_DISALLOWED' });
    } finally {
      await s.close();
    }
  });
});
