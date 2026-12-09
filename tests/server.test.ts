import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ALL_TOOLS, CORE_TOOLS } from '../src/mcp/server.js';
import { startHarness, TOKENS, type Harness } from './helpers.js';

const EXPECTED_CORE = [
  'create_opportunity_search',
  'search_businesses',
  'search_freelance_jobs',
  'get_search_results',
  'get_search_status',
  'research_business',
  'analyze_business_pain_points',
  'find_business_contacts',
  'verify_business_contacts',
  'score_opportunity',
  'generate_outreach',
  'save_outreach_draft',
  'record_outreach_event',
  'save_prospect',
  'list_saved_prospects',
  'export_prospects',
];

let h: Harness;
beforeAll(async () => {
  h = await startHarness({ config: { EXPOSE_UNCONFIGURED_TOOLS: 'true' } });
});
afterAll(async () => h.close());

describe('MCP server initialization', () => {
  it('completes the MCP handshake over Streamable HTTP and reports server info and instructions', async () => {
    const c = await h.client('free');
    expect(c.getServerVersion()).toEqual({ name: 'clienthunt-ai', version: '0.5.0', title: 'ClientHunt AI' });
    expect(c.getServerCapabilities()?.tools).toBeDefined();
    expect(c.getInstructions()).toMatch(/untrusted third-party content/);
  });

  it('serves a health check without authentication', async () => {
    const res = await request(h.url).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('rejects GET and DELETE on /mcp in stateless mode', async () => {
    expect((await request(h.url).get('/mcp')).status).toBe(405);
    expect((await request(h.url).delete('/mcp')).status).toBe(405);
  });

  it('serves no web pages', async () => {
    const res = await request(h.url).get('/');
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/json/);
  });

  it('sets security headers and hides the framework', async () => {
    const res = await request(h.url).get('/healthz');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('tool registration', () => {
  it('defines exactly the 16 approved product tools', () => {
    expect(CORE_TOOLS.map((t) => t.name).sort()).toEqual([...EXPECTED_CORE].sort());
  });

  it('lists all tools to an authenticated client with input and output schemas', async () => {
    const c = await h.client('pro');
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(ALL_TOOLS.map((t) => t.name).sort());
    expect(tools).toHaveLength(18);
    for (const t of tools) {
      expect(t.description, t.name).toBeTruthy();
      expect(t.inputSchema.type).toBe('object');
      expect(t.outputSchema?.type, t.name).toBe('object');
      expect(t.annotations?.title, t.name).toBeTruthy();
    }
  });

  it('by default hides tools whose data provider is not configured', async () => {
    const plain = await startHarness();
    try {
      const { tools } = await (await plain.client('pro')).listTools();
      const names = tools.map((t) => t.name);
      expect(names).not.toContain('search_businesses');
      expect(names).not.toContain('search_freelance_jobs');
      expect(names).not.toContain('create_opportunity_search');
      expect(names).toContain('research_business');
      expect(tools).toHaveLength(15);
    } finally {
      await plain.close();
    }
  });

  it('marks discovery and research tools as open-world and storage tools as closed-world', async () => {
    const c = await h.client('pro');
    const { tools } = await c.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(byName['research_business']!.annotations?.openWorldHint).toBe(true);
    expect(byName['list_saved_prospects']!.annotations?.openWorldHint).toBe(false);
    expect(byName['list_saved_prospects']!.annotations?.readOnlyHint).toBe(true);
  });

  it('every tool except the account and search-read tools is gated by a plan feature', () => {
    const ungated = ALL_TOOLS.filter((t) => !t.feature).map((t) => t.name).sort();
    expect(ungated).toEqual(['get_account_usage', 'get_search_results', 'get_search_status']);
    expect(ALL_TOOLS.find((t) => t.name === 'delete_prospect')?.feature).toBe('prospect_management');
  });

  it('token fixture users are distinct', () => {
    expect(new Set(Object.values(TOKENS).map((t) => t.userId)).size).toBe(4);
  });
});
