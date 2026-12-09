import * as cheerio from 'cheerio';
import type { FetchedPage } from '../types.js';

/**
 * Deterministic extraction of observable facts from a fetched HTML page.
 * Nothing here guesses: each signal is either present in the HTML or not.
 */
export interface PageSignals {
  url: string;
  status: number;
  https: boolean;
  responseTimeMs: number;
  title: string | null;
  metaDescription: string | null;
  hasViewportMeta: boolean;
  hasOpenGraph: boolean;
  h1Count: number;
  imageCount: number;
  imagesMissingAlt: number;
  copyrightYears: number[];
  platformHints: string[];
  analyticsHints: string[];
  socialLinks: { network: string; url: string }[];
  contactPageLinks: string[];
  emails: string[];
  phones: string[];
  hasContactForm: boolean;
  wordCount: number;
  truncated: boolean;
}

const SOCIAL: [string, RegExp][] = [
  ['facebook', /^https?:\/\/(www\.)?facebook\.com\/(?!sharer|share|dialog|plugins)[^?#]+/i],
  ['instagram', /^https?:\/\/(www\.)?instagram\.com\/[^?#/]+/i],
  ['linkedin', /^https?:\/\/(www\.)?linkedin\.com\/(company|in|school)\/[^?#]+/i],
  ['x', /^https?:\/\/(www\.)?(twitter|x)\.com\/(?!intent|share)[^?#/]+/i],
  ['tiktok', /^https?:\/\/(www\.)?tiktok\.com\/@[^?#/]+/i],
  ['youtube', /^https?:\/\/(www\.)?youtube\.com\/(channel|c|user|@)[^?#]*/i],
  ['pinterest', /^https?:\/\/(www\.)?pinterest\.[a-z.]+\/[^?#/]+/i],
];

/**
 * Text from third-party websites reaches the AI model, so it is treated as
 * untrusted: control and invisible characters are removed (they can hide
 * prompt-injection text) and length is capped.
 */
export function cleanText(v: string | undefined | null, max = 300): string | null {
  if (!v) return null;
  const cleaned = v
    .normalize('NFKC')
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}/gi;
const JUNK_EMAIL = /(\.(png|jpe?g|gif|svg|webp|css|js)$)|(@(example\.(com|org)|sentry\.io|wixpress\.com|domain\.com|email\.com)$)|(^(user|name|you|your\.?name)@)/i;

export function extractSignals(page: FetchedPage): PageSignals {
  const $ = cheerio.load(page.html);
  const base = new URL(page.finalUrl);
  const html = page.html;

  const abs = (href: string | undefined) => {
    if (!href) return null;
    try {
      return new URL(href, base).toString();
    } catch {
      return null;
    }
  };

  const socialLinks = new Map<string, string>();
  const contactPageLinks = new Set<string>();
  const emails = new Set<string>();
  const phones = new Set<string>();

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href')?.trim() ?? '';
    if (href.toLowerCase().startsWith('mailto:')) {
      const addr = decodeURIComponent(href.slice(7).split('?')[0] ?? '').trim().toLowerCase();
      if (addr && !JUNK_EMAIL.test(addr) && /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}$/i.test(addr)) emails.add(addr);
      return;
    }
    if (href.toLowerCase().startsWith('tel:')) {
      const num = href.slice(4).replace(/[^\d+]/g, '');
      if (num.replace(/\D/g, '').length >= 7) phones.add(num);
      return;
    }
    const url = abs(href);
    if (!url) return;
    for (const [network, re] of SOCIAL) {
      if (re.test(url) && !socialLinks.has(network)) socialLinks.set(network, url.split('?')[0]!);
    }
    const u = new URL(url);
    const label = $(el).text().trim().toLowerCase();
    if (u.host === base.host && (/contact|get-in-touch|enquir|inquir/i.test(u.pathname) || /^contact/.test(label))) {
      contactPageLinks.add(u.origin + u.pathname);
    }
  });

  const bodyText = $('body').text().replace(/\s+/g, ' ').trim();
  for (const m of bodyText.match(EMAIL_RE) ?? []) {
    const e = m.toLowerCase();
    if (!JUNK_EMAIL.test(e)) emails.add(e);
  }

  const copyrightYears = [...bodyText.matchAll(/(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?(\d{4})/gi)]
    .map((m) => Number(m[1]))
    .filter((y) => y > 1990 && y < 2100);

  const platformHints: string[] = [];
  if (/cdn\.shopify\.com|Shopify\.theme/i.test(html)) platformHints.push('shopify');
  if (/wp-content\/|wp-includes\//i.test(html)) platformHints.push('wordpress');
  if (/woocommerce/i.test(html)) platformHints.push('woocommerce');
  if (/static\.wixstatic\.com|wix\.com/i.test(html)) platformHints.push('wix');
  if (/squarespace/i.test(html)) platformHints.push('squarespace');
  if (/webflow/i.test(html)) platformHints.push('webflow');

  const analyticsHints: string[] = [];
  if (/googletagmanager\.com\/gtm\.js|GTM-[A-Z0-9]+/.test(html)) analyticsHints.push('google_tag_manager');
  if (/gtag\(|googletagmanager\.com\/gtag|google-analytics\.com/.test(html)) analyticsHints.push('google_analytics');
  if (/connect\.facebook\.net\/.*fbevents\.js|fbq\(/.test(html)) analyticsHints.push('meta_pixel');
  if (/analytics\.tiktok\.com/.test(html)) analyticsHints.push('tiktok_pixel');

  const images = $('img');
  let missingAlt = 0;
  images.each((_, el) => {
    const alt = $(el).attr('alt');
    if (alt === undefined || alt.trim() === '') missingAlt++;
  });

  const hasContactForm =
    $('form').filter((_, f) => $(f).find('input[type=email], textarea').length > 0).length > 0;

  return {
    url: page.finalUrl,
    status: page.status,
    https: base.protocol === 'https:',
    responseTimeMs: page.responseTimeMs,
    title: cleanText($('title').first().text(), 150),
    metaDescription: cleanText($('meta[name="description"]').attr('content'), 300),
    hasViewportMeta: $('meta[name="viewport"]').length > 0,
    hasOpenGraph: $('meta[property^="og:"]').length > 0,
    h1Count: $('h1').length,
    imageCount: images.length,
    imagesMissingAlt: missingAlt,
    copyrightYears,
    platformHints,
    analyticsHints,
    socialLinks: [...socialLinks].map(([network, url]) => ({ network, url })),
    contactPageLinks: [...contactPageLinks].slice(0, 5),
    emails: [...emails].slice(0, 20),
    phones: [...phones].slice(0, 10),
    hasContactForm,
    wordCount: bodyText ? bodyText.split(' ').length : 0,
    truncated: page.truncated,
  };
}

const ROLE_MAILBOXES =
  /^(info|hello|hi|contact|contactus|sales|support|help|admin|office|team|enquiries|enquiry|inquiries|inquiry|bookings?|orders?|reception|marketing|press|media|careers|jobs|hr|accounts|billing|service|customerservice|care)@/i;

export function mailboxKind(email: string): 'role' | 'named' | 'unknown' {
  if (ROLE_MAILBOXES.test(email)) return 'role';
  const local = email.split('@')[0] ?? '';
  if (/^[a-z]+([._-][a-z]+)?$/i.test(local)) return 'named';
  return 'unknown';
}
