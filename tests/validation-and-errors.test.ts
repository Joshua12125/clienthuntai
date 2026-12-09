import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config/env.js';
import { ALL_TOOLS } from '../src/mcp/server.js';
import { runTool } from '../src/mcp/toolRunner.js';
import { csvCell } from '../src/services/prospects.js';
import { errorOf, ok, startHarness, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness({ config: { EXPOSE_UNCONFIGURED_TOOLS: 'true' } });
});
afterAll(async () => h.close());

describe('input validation', () => {
  it('rejects unknown arguments', async () => {
    const r = await h.call('pro', 'save_prospect', { business_name: 'A', is_admin: true });
    expect(r.isError).toBe(true);
    expect(errorOf(r).message).toMatch(/Input validation error/);
  });

  it('rejects wrong types and out-of-range values', async () => {
    expect((await h.call('pro', 'list_saved_prospects', { limit: 1000 })).isError).toBe(true);
    expect((await h.call('pro', 'list_saved_prospects', { limit: 'ten' })).isError).toBe(true);
  });

  it('rejects non-http URLs and malformed ids', async () => {
    expect(errorOf(await h.call('pro', 'research_business', { url: 'javascript:alert(1)' })).message).toMatch(/http/);
    expect(errorOf(await h.call('pro', 'score_opportunity', { prospect_id: 'abc', freelancer_services: ['seo'] })).message).toMatch(/Input validation/);
  });

  it('enforces cross-field rules', async () => {
    expect(errorOf(await h.call('pro', 'research_business', {})).message).toMatch(/url or prospect_id/);
    expect(errorOf(await h.call('premium', 'create_opportunity_search', { kind: 'jobs' })).message).toMatch(/job_query/);
  });

  it('rejects unknown service categories', async () => {
    const r = await h.call('pro', 'search_businesses', { services: ['hacking'] });
    expect(errorOf(r).message).toMatch(/Input validation/);
  });

  it('does not charge usage for invalid input', async () => {
    await h.call('free', 'analyze_business_pain_points', { url: 'ftp://x' });
    const usage = ok<{ usage: { research_runs: { used: number } } }>(await h.call('free', 'get_account_usage', {}));
    expect(usage.usage.research_runs.used).toBe(0);
  });
});

describe('error handling', () => {
  it('returns PROVIDER_NOT_CONFIGURED for discovery without a provider, and charges nothing', async () => {
    const r = await h.call('pro', 'search_businesses', { services: ['seo'], location: 'Lagos' });
    const err = errorOf(r);
    expect(err.code).toBe('PROVIDER_NOT_CONFIGURED');
    expect(err.message).toMatch(/No usage was charged/);
    const jobs = await h.call('pro', 'search_freelance_jobs', { skills: ['shopify'] });
    expect(errorOf(jobs).code).toBe('PROVIDER_NOT_CONFIGURED');
    const usage = ok<{ usage: { searches: { used: number } } }>(await h.call('pro', 'get_account_usage', {}));
    expect(usage.usage.searches.used).toBe(0);
  });

  it('returns NOT_FOUND for unknown records', async () => {
    const r = await h.call('pro', 'get_search_status', { search_id: '00000000-0000-4000-8000-000000000000' });
    expect(errorOf(r).code).toBe('NOT_FOUND');
  });

  it('masks unexpected internal errors and releases usage', async () => {
    const def = { ...ALL_TOOLS.find((t) => t.name === 'export_prospects')! };
    def.handler = async () => {
      throw new Error('db connection string postgres://secret@host');
    };
    const extra = { authInfo: { token: 't', clientId: 'c', scopes: [], extra: { userId: 'user-internal' } } } as never;
    const r = await runTool(def, { include_contacts: true }, extra, h.deps);
    const err = errorOf(r);
    expect(err.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(r)).not.toMatch(/secret/);
    const ent = await h.deps.entitlements.resolve('user-internal');
    expect((await h.deps.usage.summary(ent)).exports!.used).toBe(0);
  });

  it('answers malformed JSON with a JSON-RPC parse error', async () => {
    const res = await request(h.url)
      .post('/mcp')
      .set('Authorization', 'Bearer free-user-token-0000000001')
      .set('Content-Type', 'application/json')
      .send('{"jsonrpc":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe(-32700);
  });

  it('neutralises spreadsheet formula injection in CSV cells', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell('Normal, Co')).toBe('"Normal, Co"');
  });
});

describe('configuration safety', () => {
  it('refuses dev auth, private crawling and silent ephemeral storage in production', () => {
    try {
      loadConfig({ NODE_ENV: 'production', AUTH_MODE: 'dev', CRAWLER_ALLOW_PRIVATE_NETWORKS: 'true' });
      throw new Error('should have failed');
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      const msg = (e as Error).message;
      expect(msg).toMatch(/AUTH_MODE=dev is not allowed/);
      expect(msg).toMatch(/Private network crawling/);
      expect(msg).toMatch(/memory storage/);
      expect(msg).toMatch(/PUBLIC_MCP_URL/);
    }
  });

  it('requires issuer and JWKS in jwt mode', () => {
    expect(() => loadConfig({ AUTH_MODE: 'jwt' })).toThrow(/AUTH_ISSUER/);
    expect(
      loadConfig({ AUTH_MODE: 'jwt', AUTH_ISSUER: 'https://x.supabase.co/auth/v1', AUTH_JWKS_URL: 'https://x.supabase.co/auth/v1/.well-known/jwks.json' })
        .AUTH_MODE,
    ).toBe('jwt');
  });
});
