import dns from 'node:dns';
import net from 'node:net';
import { Agent, fetch } from 'undici';
import robotsParser from 'robots-parser';
import { AppError } from '../../lib/errors.js';
import type { FetchedPage, WebPageFetcher } from '../types.js';

/**
 * Public-web page fetcher with SSRF protection and robots.txt compliance.
 *  - only http/https, only ports 80/443 (unless private networks allowed for tests)
 *  - every DNS answer and every redirect hop is checked against private ranges
 *  - responses are size-capped and time-limited
 *  - robots.txt is fetched once per origin and honored for our user agent
 */

const blocked = new net.BlockList();
for (const [addr, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(addr, prefix, 'ipv4');
}
for (const [addr, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['64:ff9b::', 96],
  ['2001:db8::', 32],
] as const) {
  blocked.addSubnet(addr, prefix, 'ipv6');
}

export function isPrivateAddress(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return blocked.check(ip, 'ipv4');
  if (family === 6) {
    const lower = ip.toLowerCase();
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped?.[1]) return blocked.check(mapped[1], 'ipv4');
    return blocked.check(lower, 'ipv6');
  }
  return true;
}

export interface SafeFetcherOptions {
  userAgent: string;
  timeoutMs: number;
  maxBytes: number;
  allowPrivateNetworks: boolean;
  maxRedirects?: number;
}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;

export class SafeWebFetcher implements WebPageFetcher {
  private readonly agent: Agent;
  private readonly robotsCache = new Map<string, { at: number; robots: ReturnType<typeof robotsParser> | 'deny-all' }>();

  constructor(private readonly opts: SafeFetcherOptions) {
    const allowPrivate = opts.allowPrivateNetworks;
    const guardedLookup = (hostname: string, options: dns.LookupOptions, cb: LookupCb) => {
      dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
        if (err) return cb(err, '');
        const list = addresses as dns.LookupAddress[];
        const safe = allowPrivate ? list : list.filter((a) => !isPrivateAddress(a.address));
        if (safe.length === 0) {
          const e = new Error(`Blocked private address for ${hostname}`) as NodeJS.ErrnoException;
          e.code = 'EBLOCKED';
          return cb(e, '');
        }
        if (options.all) return cb(null, safe);
        const first = safe[0]!;
        return cb(null, first.address, first.family);
      });
    };
    this.agent = new Agent({
      connect: { lookup: guardedLookup as never, timeout: opts.timeoutMs },
      headersTimeout: opts.timeoutMs,
      bodyTimeout: opts.timeoutMs,
    });
  }

  validateUrl(raw: string): URL {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new AppError('VALIDATION_ERROR', `Not a valid URL: ${raw}`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new AppError('FETCH_BLOCKED', 'Only http and https URLs can be researched');
    }
    if (url.username || url.password) throw new AppError('FETCH_BLOCKED', 'URLs with credentials are not allowed');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!this.opts.allowPrivateNetworks) {
      if (url.port && url.port !== '80' && url.port !== '443') {
        throw new AppError('FETCH_BLOCKED', 'Only standard web ports (80, 443) can be researched');
      }
      if (net.isIP(host) && isPrivateAddress(host)) {
        throw new AppError('FETCH_BLOCKED', 'Private and internal network addresses cannot be researched');
      }
      if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
        throw new AppError('FETCH_BLOCKED', 'Internal hostnames cannot be researched');
      }
    }
    url.hash = '';
    return url;
  }

  private async rawGet(url: URL): Promise<FetchedPage> {
    const started = Date.now();
    let current = url;
    const maxRedirects = this.opts.maxRedirects ?? 5;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      let res;
      try {
        res = await fetch(current, {
          dispatcher: this.agent,
          redirect: 'manual',
          headers: { 'user-agent': this.opts.userAgent, accept: 'text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.1' },
          signal: AbortSignal.timeout(this.opts.timeoutMs),
        });
      } catch (e) {
        const cause = (e as { cause?: { code?: string } }).cause;
        if (cause?.code === 'EBLOCKED') throw new AppError('FETCH_BLOCKED', 'The site resolves to a private network address');
        throw new AppError('FETCH_FAILED', `Could not reach ${current.origin}`, { url: current.toString() });
      }
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get('location');
        await res.body?.cancel();
        if (!loc) throw new AppError('FETCH_FAILED', 'Redirect without location', { url: current.toString() });
        current = this.validateUrl(new URL(loc, current).toString());
        continue;
      }
      const { text, truncated } = await this.readCapped(res.body);
      return {
        requestedUrl: url.toString(),
        finalUrl: current.toString(),
        status: res.status,
        contentType: res.headers.get('content-type') ?? '',
        html: text,
        responseTimeMs: Date.now() - started,
        truncated,
        fetchedAt: new Date().toISOString(),
      };
    }
    throw new AppError('FETCH_FAILED', 'Too many redirects', { url: url.toString() });
  }

  private async readCapped(body: ReadableStream<Uint8Array> | null): Promise<{ text: string; truncated: boolean }> {
    if (!body) return { text: '', truncated: false };
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let truncated = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > this.opts.maxBytes) {
        truncated = true;
        chunks.push(value.subarray(0, value.byteLength - (size - this.opts.maxBytes)));
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
    return { text: Buffer.concat(chunks).toString('utf8'), truncated };
  }

  async isAllowedByRobots(url: URL): Promise<boolean> {
    const origin = url.origin;
    const cached = this.robotsCache.get(origin);
    let entry = cached && Date.now() - cached.at < 3_600_000 ? cached.robots : undefined;
    if (!entry) {
      const robotsUrl = new URL('/robots.txt', origin);
      try {
        const page = await this.rawGet(robotsUrl);
        if (page.status >= 500) entry = 'deny-all'; // RFC 9309: unreachable robots => assume disallow
        else if (page.status >= 400) entry = robotsParser(robotsUrl.toString(), '');
        else entry = robotsParser(robotsUrl.toString(), page.html);
      } catch (e) {
        if (e instanceof AppError && e.code === 'FETCH_BLOCKED') throw e;
        entry = 'deny-all';
      }
      this.robotsCache.set(origin, { at: Date.now(), robots: entry });
    }
    if (entry === 'deny-all') return false;
    return entry.isAllowed(url.toString(), this.opts.userAgent) !== false;
  }

  async fetchPage(raw: string): Promise<FetchedPage> {
    const url = this.validateUrl(raw);
    if (!(await this.isAllowedByRobots(url))) {
      throw new AppError('ROBOTS_DISALLOWED', `robots.txt for ${url.origin} does not allow fetching this page`, {
        url: url.toString(),
      });
    }
    const page = await this.rawGet(url);
    if (page.status >= 400) {
      throw new AppError('FETCH_FAILED', `The site returned HTTP ${page.status}`, { url: url.toString(), status: page.status });
    }
    return page;
  }
}
