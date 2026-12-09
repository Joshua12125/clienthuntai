import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { DevTokenVerifier } from '../src/auth/verifiers.js';
import { loadConfig } from '../src/config/env.js';
import { buildDeps, type Deps } from '../src/container.js';
import type { Db } from '../src/db/db.js';
import { createHttpApp } from '../src/http/app.js';
import { createLogger } from '../src/lib/logger.js';
import { buildProviders } from '../src/providers/registry.js';
import type { BusinessResult, BusinessSearchProvider, JobSearchProvider, MxResolver, ProviderRegistry } from '../src/providers/types.js';
import type { PlanId } from '../src/subscriptions/plans.js';

export const TOKENS = {
  free: { token: 'free-user-token-0000000001', userId: 'user-free' },
  pro: { token: 'pro-user-token-00000000002', userId: 'user-pro' },
  premium: { token: 'premium-user-token-0000003', userId: 'user-premium' },
  other: { token: 'other-user-token-000000004', userId: 'user-other' },
} as const;

export function testConfig(extra: Record<string, string> = {}) {
  return loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    LOG_LEVEL: 'silent',
    HOST: '127.0.0.1',
    CRAWLER_ALLOW_PRIVATE_NETWORKS: 'true',
    CRAWLER_TIMEOUT_MS: '3000',
    ...extra,
  });
}

/** TEST FIXTURE ONLY: stands in for a real search vendor so the pipeline can be exercised. */
export class FixtureBusinessSearch implements BusinessSearchProvider {
  readonly name = 'test-fixture';
  readonly attribution = 'Test fixture data';
  readonly retention = 'store' as const;
  calls = 0;
  fail = false;
  async searchBusinesses(q: { limit: number }): Promise<BusinessResult[]> {
    this.calls++;
    if (this.fail) throw new Error('upstream down');
    const base = { provider: this.name, retention: this.retention };
    const items: BusinessResult[] = [
      { ...base, providerRef: 'b1', name: 'Fixture Bakery', website: 'https://bakery.example', location: 'Lagos', category: 'bakery', sourceUrl: 'https://directory.example/bakery' },
      { ...base, providerRef: 'd1', name: 'Fixture Dental', website: 'https://dental.example', location: 'Lagos', category: 'dentist', sourceUrl: 'https://directory.example/dental' },
      { ...base, providerRef: 'x1', name: 'No Source Co', sourceUrl: 'not-a-url' },
    ];
    return items.slice(0, q.limit + 1);
  }
}

export class FixtureJobSearch implements JobSearchProvider {
  readonly name = 'test-fixture';
  readonly attribution = 'Test fixture jobs';
  async searchJobs() {
    return [{ title: 'Shopify store fixes', platform: 'fixture-board', url: 'https://jobs.example/1', provider: this.name }];
  }
}

export const fakeMx: MxResolver = {
  async resolveMx(domain: string) {
    if (domain.endsWith('nomail.test')) {
      const e = new Error('nodata') as NodeJS.ErrnoException;
      e.code = 'ENODATA';
      throw e;
    }
    return [{ exchange: `mx.${domain}`, priority: 10 }];
  },
};

export interface Harness {
  deps: Deps;
  url: string;
  close(): Promise<void>;
  client(tokenKey: keyof typeof TOKENS): Promise<Client>;
  call(tokenKey: keyof typeof TOKENS, name: string, args?: Record<string, unknown>): Promise<CallToolResult>;
  setPlan(tokenKey: keyof typeof TOKENS, plan: PlanId): Promise<void>;
}

export async function startHarness(opts: { providers?: Partial<ProviderRegistry>; config?: Record<string, string>; db?: Db } = {}): Promise<Harness> {
  const config = testConfig(opts.config);
  const logger = createLogger('silent');
  const base = buildProviders(config, logger);
  const providers: ProviderRegistry = { ...base, mx: fakeMx, ...opts.providers };
  const deps = buildDeps(config, logger, { providers, ...(opts.db ? { db: opts.db } : {}) });
  const verifier = new DevTokenVerifier(Object.values(TOKENS));
  const app = createHttpApp(deps, verifier);
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;
  const clients: Client[] = [];

  const client = async (tokenKey: keyof typeof TOKENS) => {
    const c = new Client({ name: 'test-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${TOKENS[tokenKey].token}` } },
    });
    await c.connect(transport);
    clients.push(c);
    return c;
  };
  const cache = new Map<string, Client>();
  return {
    deps,
    url,
    client,
    async call(tokenKey, name, args = {}) {
      let c = cache.get(tokenKey);
      if (!c) {
        c = await client(tokenKey);
        cache.set(tokenKey, c);
      }
      return (await c.callTool({ name, arguments: args })) as CallToolResult;
    },
    async setPlan(tokenKey, plan) {
      const now = new Date();
      await deps.subscriptionRepo.upsert({
        userId: TOKENS[tokenKey].userId,
        planId: plan,
        status: 'active',
        interval: 'month',
        currentPeriodStart: now,
        currentPeriodEnd: new Date(now.getTime() + 30 * 86_400_000),
        cancelAtPeriodEnd: false,
        updatedAt: now,
      });
    },
    async close() {
      await Promise.all(clients.map((c) => c.close().catch(() => undefined)));
      await deps.jobs.drain();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

export function errorOf(r: CallToolResult): { code: string; message: string; details?: Record<string, unknown> } {
  if (!r.isError) throw new Error(`expected error, got success: ${JSON.stringify(r.structuredContent)}`);
  const text = (r.content[0] as { text: string }).text;
  try {
    return JSON.parse(text).error;
  } catch {
    // SDK-level errors (e.g. input validation) are plain text.
    return { code: 'SDK_ERROR', message: text };
  }
}

export function ok<T = Record<string, unknown>>(r: CallToolResult): T {
  if (r.isError) throw new Error(`expected success, got error: ${(r.content[0] as { text: string }).text}`);
  return r.structuredContent as T;
}

/** A tiny local website to research. Paths map to HTML; robots.txt is configurable. */
export async function startSite(pages: Record<string, string>, robots = 'User-agent: *\nAllow: /\n') {
  const server = http.createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    if (path === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end(robots);
    }
    const body = pages[path];
    if (body === undefined) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

export const WEAK_SITE_HTML = `<!doctype html><html><head><title>Joe's</title></head>
<body>
  <p>Welcome to Joe's Plumbing. Call us anytime.</p>
  <img src="a.jpg"><img src="b.jpg"><img src="c.jpg"><img src="d.jpg" alt="van">
  <a href="/contact">Contact us</a>
  <footer>© 2019 Joe's Plumbing</footer>
</body></html>`;

export const CONTACT_PAGE_HTML = `<!doctype html><html><head><title>Contact Joe's Plumbing</title></head>
<body>
  <h1>Contact</h1>
  <a href="mailto:info@joesplumbing.test">info@joesplumbing.test</a>
  <p>Or email joe.smith@joesplumbing.test</p>
  <a href="tel:+1 (555) 010-2030">Call</a>
  <a href="https://www.facebook.com/joesplumbing">Facebook</a>
  <form><input type="email" name="email"><textarea name="msg"></textarea></form>
</body></html>`;

export const STRONG_SITE_HTML = `<!doctype html><html><head>
<title>Acme Studio | Brand and Web Design</title>
<meta name="description" content="Award winning studio">
<meta name="viewport" content="width=device-width">
<meta property="og:title" content="Acme">
<script async src="https://www.googletagmanager.com/gtag/js?id=G-XXXX"></script>
</head><body><h1>Acme</h1><a href="https://instagram.com/acme">IG</a>
<p>${'words '.repeat(200)}</p><footer>© ${new Date().getUTCFullYear()} Acme</footer></body></html>`;
