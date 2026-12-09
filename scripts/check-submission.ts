/**
 * Validates the directory submission package against the published limits.
 *   npx tsx scripts/check-submission.ts           report errors and publication blockers
 *   npx tsx scripts/check-submission.ts --strict  also fail on blockers (placeholders, .example domains)
 * Sources: developers.openai.com/plugins/deploy/submission (OpenAI limits),
 *          claude.com/docs/connectors/building/submission (Claude listing limits).
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ALL_TOOLS } from '../src/mcp/server.js';

const ROOT = fileURLToPath(new URL('../submission/', import.meta.url));

export interface CheckResult {
  errors: string[];
  blockers: string[];
}

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
export const contrast = (a: string, b: string) => {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1! + 0.05) / (l2! + 0.05);
};

function pngSize(path: string) {
  const buf = readFileSync(path);
  if (buf.toString('ascii', 1, 4) !== 'PNG') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

const PROMO = /\b(pricing|price|subscription|subscribe|trial|discount|upgrade|premium plan|pro plan|credits?|best|official|#1)\b/i;
const PLACEHOLDER = /\[[A-Z][^\]]*\]|\.example\b/;

export function checkSubmission(): CheckResult {
  const errors: string[] = [];
  const blockers: string[] = [];
  const max = (label: string, v: string | undefined, n: number) => {
    if (v === undefined || v === '') errors.push(`${label} is missing`);
    else if (v.length > n) errors.push(`${label} is ${v.length} chars (max ${n})`);
  };
  const https = (label: string, v: string | undefined) => {
    if (!v) return errors.push(`${label} is missing`);
    if (PLACEHOLDER.test(v)) blockers.push(`${label} still uses a placeholder (${v})`);
    if (!/^https:\/\/[^\s@]+$/.test(v) || v.length > 1024) errors.push(`${label} must be an HTTPS URL without credentials, max 1024 chars`);
  };
  const toolNames = new Set(ALL_TOOLS.map((t) => t.name));

  // ---------- ChatGPT (OpenAI plugin) ----------
  const pluginRaw = readFileSync(ROOT + 'openai/plugin.json', 'utf8');
  const plugin = JSON.parse(pluginRaw);
  const oa = plugin.extensions?.['com.openai'] ?? {};
  const ui = oa.interface ?? {};
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(plugin.name) || plugin.name.length > 64) errors.push('plugin name must be lowercase kebab-case, max 64');
  max('plugin.version', plugin.version, 64);
  max('plugin.description', plugin.description, 4000);
  max('author.name', plugin.author?.name, 120);
  if ((plugin.keywords ?? []).length > 25) errors.push('keywords: max 25');
  max('interface.displayName', ui.displayName, 30);
  max('interface.shortDescription', ui.shortDescription, 30);
  max('interface.longDescription', ui.longDescription, 4000);
  max('interface.developerName', ui.developerName, 80);
  if (!Array.isArray(ui.capabilities) || ui.capabilities.length > 20 || ui.capabilities.some((c: string) => c.length > 120)) {
    errors.push('interface.capabilities: up to 20 items of 120 chars');
  }
  for (const k of ['websiteURL', 'privacyPolicyURL', 'termsOfServiceURL', 'supportURL']) https(`interface.${k}`, ui[k]);
  https('author.url', plugin.author?.url);
  const prompts: string[] = ui.defaultPrompt ?? [];
  if (prompts.length > 3 || prompts.some((p) => p.length > 128) || new Set(prompts).size !== prompts.length || prompts.some((p) => p.includes('@'))) {
    errors.push('defaultPrompt: up to 3 unique strings of 128 chars, no @mentions');
  }
  if (!/^#[0-9A-Fa-f]{6}$/.test(ui.brandColor ?? '') || contrast(ui.brandColor, '#FFFFFF') < 2) errors.push('brandColor needs 2:1 contrast against white');
  if (ui.brandColorDark && (!/^#[0-9A-Fa-f]{6}$/.test(ui.brandColorDark) || contrast(ui.brandColorDark, '#212121') < 2)) {
    errors.push('brandColorDark needs 2:1 contrast against #212121');
  }
  for (const k of ['logo', 'composerIcon']) {
    const rel = ui[k] as string | undefined;
    if (!rel?.startsWith('./')) {
      errors.push(`interface.${k} must be a ./ relative path`);
      continue;
    }
    const file = ROOT + 'openai/../' + rel.slice(2);
    if (!existsSync(file)) {
      errors.push(`interface.${k} file not found: ${rel}`);
      continue;
    }
    const size = pngSize(file);
    if (!size || size.width !== size.height || size.width < 48 || size.width > 4096) errors.push(`${rel} must be a square PNG 48-4096px`);
    if (statSync(file).size > 5 * 1024 * 1024) errors.push(`${rel} exceeds 5 MiB`);
  }
  for (const field of ['description', 'longDescription', 'shortDescription']) {
    const v = field === 'description' ? plugin.description : ui[field];
    if (v && PROMO.test(v)) errors.push(`${field} must not advertise pricing, plans or promotions, or use promotional terms`);
  }
  if (/test_credentials|reviewer_instructions/.test(pluginRaw)) errors.push('credentials or reviewer instructions must not be in the package');
  const tc = oa.review?.test_cases ?? {};
  if ((tc.positive ?? []).length !== 5) errors.push('exactly 5 positive test cases are required');
  if ((tc.negative ?? []).length !== 3) errors.push('exactly 3 negative test cases are required');
  for (const [i, c] of (tc.positive ?? []).entries()) {
    for (const f of ['description', 'prompt', 'tools_triggered', 'expected_behavior']) if (!c[f]) errors.push(`positive[${i}].${f} missing`);
    if (typeof c.tools_triggered !== 'string') errors.push(`positive[${i}].tools_triggered must be a comma-separated string`);
    for (const t of String(c.tools_triggered).split(',').map((s: string) => s.trim())) {
      if (!toolNames.has(t)) errors.push(`positive[${i}] names unknown tool ${t}`);
    }
  }
  for (const [i, c] of (tc.negative ?? []).entries()) for (const f of ['description', 'prompt']) if (!c[f]) errors.push(`negative[${i}].${f} missing`);
  if (oa.review?.commerce !== false) errors.push('review.commerce should be false (ClientHunt sells nothing inside ChatGPT)');
  if (!oa.review?.demo_recording_url || PLACEHOLDER.test(oa.review.demo_recording_url)) blockers.push('review.demo_recording_url: record the demo video and add its URL');

  const mcp = JSON.parse(readFileSync(ROOT + 'openai/mcp.json', 'utf8'));
  const servers = Object.values(mcp.mcpServers ?? {}) as { url: string; type: string; headers?: object; extensions?: { 'com.openai'?: { auth?: Record<string, any> } } }[];
  if (servers.length !== 1) errors.push('mcp.json must declare exactly one remote MCP server');
  const srv = servers[0];
  if (srv) {
    https('mcp server url', srv.url);
    if (srv.headers && Object.keys(srv.headers).length) errors.push('public submissions cannot use fixed headers');
    const auth = srv.extensions?.['com.openai']?.auth;
    if (!auth || auth.type === 'none') errors.push('ClientHunt is account-based: auth.type must be oauth');
    else {
      https('auth.authorizationUrl', auth.authorizationUrl);
      https('auth.tokenUrl', auth.tokenUrl);
      if (auth.client?.mode === 'dcr') https('auth.client.registrationUrl', auth.client.registrationUrl);
      if (!['dcr', 'cimd', 'provided'].includes(auth.client?.mode)) errors.push('auth.client.mode must be dcr, cimd or provided');
      if (auth.client?.clientSecret) errors.push('client secrets belong in the dashboard, not the ZIP');
    }
  }
  if (PLACEHOLDER.test(ui.developerName ?? '') || PLACEHOLDER.test(plugin.author?.name ?? '')) blockers.push('developerName/author.name: use the verified OpenAI developer identity');
  if (PLACEHOLDER.test(ui.category ?? '')) blockers.push('interface.category: choose a category in the portal and set it here');

  // ---------- Claude ----------
  const listing = JSON.parse(readFileSync(ROOT + 'claude/listing.json', 'utf8'));
  const l = listing.listing;
  max('claude name', l.name, 100);
  max('claude oneLiner', l.oneLiner, 200);
  max('claude description', l.description, 2000);
  if (!Array.isArray(l.categories) || l.categories.length < 1 || l.categories.length > 5) errors.push('claude categories: 1 to 5');
  if (l.categories?.some((c: string) => PLACEHOLDER.test(c))) blockers.push('claude categories: choose them in the portal');
  https('claude documentationUrl', l.documentationUrl);
  https('claude privacyPolicyUrl', l.privacyPolicyUrl);
  https('claude serverUrl', listing.connection.serverUrl);
  if ((listing.examplePrompts ?? []).length < 3) errors.push('claude: at least three example prompts (Software Directory Policy 3)');
  if (!existsSync(ROOT + l.icon)) errors.push('claude icon file missing');

  // ---------- Legal documents ----------
  for (const doc of ['../legal/PRIVACY_POLICY.md', '../legal/TERMS_OF_SERVICE.md', '../legal/SUPPORT.md', '../docs/USER_GUIDE.md']) {
    const text = readFileSync(ROOT + doc, 'utf8');
    const holes = new Set(text.match(/\[[A-Z][A-Z0-9 ,.:/'()_-]*\]/g) ?? []);
    if (holes.size) blockers.push(`${doc.replace('../', '')}: fill ${[...holes].join(', ')}`);
    if (/DRAFT FOR LEGAL REVIEW/.test(text)) blockers.push(`${doc.replace('../', '')}: legal review pending (remove the draft banner after review)`);
  }
  return { errors, blockers };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { errors, blockers } = checkSubmission();
  const strict = process.argv.includes('--strict');
  for (const e of errors) console.log(`ERROR    ${e}`);
  for (const b of blockers) console.log(`BLOCKER  ${b}`);
  console.log(`\n${errors.length} error(s), ${blockers.length} publication blocker(s)`);
  process.exit(errors.length || (strict && blockers.length) ? 1 : 0);
}
