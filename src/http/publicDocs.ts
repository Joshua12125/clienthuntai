import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { marked } from 'marked';
import type { AppConfig } from '../config/env.js';

/**
 * Serves the legal and support documents that both directories require as
 * public HTTPS URLs (privacy policy, terms, support, user guide). These are
 * static documents rendered from the Markdown in /legal and /docs; there is no
 * web application, login or dashboard here. Disabled unless SERVE_LEGAL_PAGES=true.
 */
const DOCS: Record<string, { file: string; title: string }> = {
  '/privacy': { file: 'legal/PRIVACY_POLICY.md', title: 'Privacy Policy' },
  '/terms': { file: 'legal/TERMS_OF_SERVICE.md', title: 'Terms of Service' },
  '/support': { file: 'legal/SUPPORT.md', title: 'Support' },
  '/docs': { file: 'docs/USER_GUIDE.md', title: 'User Guide' },
};

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function renderDocument(markdown: string, title: string): string {
  const body = marked.parse(markdown, { async: false });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} | ClientHunt AI</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;color:#1a1a1a}h1,h2,h3{line-height:1.25}code{background:#f3f3f3;padding:0 .2em}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:.3em .6em}</style>
</head><body>${body}</body></html>`;
}

export function publicDocumentRouter(_config: AppConfig, root = fileURLToPath(new URL('../../', import.meta.url))): Router {
  const router = Router();
  const cache = new Map<string, string>();
  for (const [path, doc] of Object.entries(DOCS)) {
    router.get(path, (_req, res) => {
      let html = cache.get(path);
      if (!html) {
        html = renderDocument(readFileSync(root + doc.file, 'utf8'), doc.title);
        cache.set(path, html);
      }
      res.set({
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src https:",
        'Cache-Control': 'public, max-age=3600',
      });
      res.type('html').send(html);
    });
  }
  return router;
}
