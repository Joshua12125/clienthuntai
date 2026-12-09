import { randomUUID } from 'node:crypto';
import type { Finding, ServiceCategory } from '../domain/types.js';
import type { PageSignals } from '../providers/website/analyzer.js';

/**
 * Rule-based, evidence-backed findings from observed page signals.
 * Each rule only fires on something actually present (or absent) in the HTML
 * we fetched, and records exactly what was observed and where.
 */

function finding(
  s: PageSignals,
  kind: Finding['kind'],
  category: ServiceCategory,
  summary: string,
  evidence: string,
  confidence: Finding['confidence'],
): Finding {
  return {
    id: randomUUID(),
    kind,
    category,
    summary,
    evidence,
    sourceUrl: s.url,
    observedAt: new Date().toISOString(),
    confidence,
    origin: 'website_analysis',
  };
}

export function observationsFrom(s: PageSignals): Finding[] {
  const out: Finding[] = [];
  if (s.title) out.push(finding(s, 'observation', 'seo', `Page title: "${s.title.slice(0, 120)}"`, '<title> element', 'high'));
  if (s.platformHints.length)
    out.push(
      finding(s, 'observation', s.platformHints.some((p) => ['shopify', 'woocommerce'].includes(p)) ? 'ecommerce' : 'web_development',
        `Site appears to run on ${s.platformHints.join(', ')}`, 'Platform-specific asset paths found in homepage HTML', 'medium'),
    );
  if (s.analyticsHints.length)
    out.push(finding(s, 'observation', 'analytics', `Tracking detected: ${s.analyticsHints.join(', ')}`, 'Tracking script references in homepage HTML', 'medium'));
  if (s.socialLinks.length)
    out.push(
      finding(s, 'observation', 'social_media', `Links to social profiles: ${s.socialLinks.map((l) => l.network).join(', ')}`,
        s.socialLinks.map((l) => l.url).join(' '), 'high'),
    );
  return out;
}

export function painPointsFrom(s: PageSignals, now = new Date()): Finding[] {
  const out: Finding[] = [];
  if (!s.https)
    out.push(finding(s, 'pain_point', 'web_development', 'Site is not served over HTTPS', `Final URL uses http: ${s.url}`, 'high'));
  if (!s.hasViewportMeta)
    out.push(
      finding(s, 'pain_point', 'web_design', 'No mobile viewport setting; pages may not display well on phones',
        'No <meta name="viewport"> tag in the homepage HTML', 'high'),
    );
  if (!s.metaDescription)
    out.push(finding(s, 'pain_point', 'seo', 'Homepage has no meta description for search results', 'No <meta name="description"> tag', 'high'));
  if (!s.title || s.title.length < 10)
    out.push(finding(s, 'pain_point', 'seo', 'Homepage title is missing or very short', `Title: ${s.title ? `"${s.title}"` : 'none'}`, 'high'));
  if (s.h1Count === 0)
    out.push(finding(s, 'pain_point', 'seo', 'Homepage has no main H1 heading', 'No <h1> element found', 'medium'));
  if (s.imageCount >= 4 && s.imagesMissingAlt / s.imageCount >= 0.5)
    out.push(
      finding(s, 'pain_point', 'seo', 'Most homepage images have no alt text',
        `${s.imagesMissingAlt} of ${s.imageCount} <img> elements lack alt text`, 'high'),
    );
  if (s.responseTimeMs > 3000)
    out.push(
      finding(s, 'pain_point', 'web_development', 'Homepage was slow to load in our check',
        `Full HTML response took ${(s.responseTimeMs / 1000).toFixed(1)}s from our server; a single measurement`, 'low'),
    );
  if (s.analyticsHints.length === 0)
    out.push(
      finding(s, 'opportunity', 'analytics', 'No common analytics or ad tracking detected',
        'No Google Analytics, Tag Manager, Meta Pixel or TikTok Pixel references in homepage HTML (scripts loaded later by consent tools would not show here)',
        'medium'),
    );
  if (s.socialLinks.length === 0)
    out.push(finding(s, 'opportunity', 'social_media', 'Homepage does not link to any social profiles', 'No links to major social networks found', 'medium'));
  if (!s.hasOpenGraph)
    out.push(
      finding(s, 'opportunity', 'social_media', 'Shared links may show without a preview image or summary',
        'No Open Graph (og:) meta tags', 'medium'),
    );
  const latest = s.copyrightYears.length ? Math.max(...s.copyrightYears) : null;
  if (latest !== null && latest < now.getUTCFullYear() - 1)
    out.push(
      finding(s, 'pain_point', 'web_design', `Footer copyright year is ${latest}, which suggests the site has not been updated recently`,
        `Copyright notice shows ${latest}`, 'medium'),
    );
  if (s.contactPageLinks.length === 0 && !s.hasContactForm && s.emails.length === 0 && s.phones.length === 0)
    out.push(
      finding(s, 'pain_point', 'web_design', 'No clear way to contact the business from the homepage',
        'No contact page link, contact form, email or phone link found', 'medium'),
    );
  if (s.wordCount > 0 && s.wordCount < 150)
    out.push(finding(s, 'pain_point', 'seo', 'Homepage has very little text content', `About ${s.wordCount} words of visible text`, 'low'));
  if (s.platformHints.includes('shopify') || s.platformHints.includes('woocommerce'))
    out.push(
      finding(s, 'opportunity', 'ecommerce', `Online store on ${s.platformHints.filter((p) => p === 'shopify' || p === 'woocommerce').join(', ')}`,
        'Store platform assets in homepage HTML', 'medium'),
    );
  return out;
}
