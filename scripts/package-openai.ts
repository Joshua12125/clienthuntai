/**
 * Builds the ChatGPT plugin ZIP (Agent Plugins layout: plugin.json and mcp.json at
 * the root, icons under assets/). Refuses to build a final package while any
 * publication blocker remains; pass --draft to build one for portal validation.
 *   npx tsx scripts/package-openai.ts [--draft]
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSubmission } from './check-submission.js';

const ROOT = fileURLToPath(new URL('../submission/', import.meta.url));
const draft = process.argv.includes('--draft');
const { errors, blockers } = checkSubmission();
if (errors.length || (!draft && blockers.length)) {
  for (const e of errors) console.error(`ERROR    ${e}`);
  if (!draft) for (const b of blockers) console.error(`BLOCKER  ${b}`);
  console.error(draft ? 'Fix errors first.' : 'Resolve blockers, or use --draft for a validation-only package.');
  process.exit(1);
}

const stage = mkdtempSync(join(tmpdir(), 'clienthunt-plugin-'));
cpSync(join(ROOT, 'openai/plugin.json'), join(stage, 'plugin.json'));
cpSync(join(ROOT, 'openai/mcp.json'), join(stage, 'mcp.json'));
mkdirSync(join(stage, 'assets'));
cpSync(join(ROOT, 'assets/logo.png'), join(stage, 'assets/logo.png'));
cpSync(join(ROOT, 'assets/composer-icon.png'), join(stage, 'assets/composer-icon.png'));

const outDir = join(ROOT, 'out');
mkdirSync(outDir, { recursive: true });
const out = join(outDir, draft ? 'clienthunt-ai-openai-plugin-DRAFT.zip' : 'clienthunt-ai-openai-plugin.zip');
rmSync(out, { force: true });
execFileSync('zip', ['-qr', '-X', out, '.'], { cwd: stage });
rmSync(stage, { recursive: true, force: true });
console.log(`wrote ${out}`);
