/** Regenerates docs/MCP_TOOLS.md from the registered tool definitions: `npx tsx scripts/gen-tool-docs.ts`. */
import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { ALL_TOOLS, CORE_TOOLS, metadataFor } from '../src/mcp/server.js';

type JS = { type?: string | string[]; enum?: unknown[]; items?: JS; properties?: Record<string, JS>; required?: string[]; description?: string; default?: unknown; minimum?: number; maximum?: number; anyOf?: JS[] };

const typeOf = (s: JS): string => {
  if (s.enum) return s.enum.map((v) => `\`${String(v)}\``).join(' \\| ');
  if (s.anyOf) return s.anyOf.map(typeOf).join(' \\| ');
  if (s.type === 'array') return `${s.items ? typeOf(s.items) : 'any'}[]`;
  if (s.type === 'object' && s.properties) return `object { ${Object.keys(s.properties).join(', ')} }`;
  return Array.isArray(s.type) ? s.type.join('\\|') : (s.type ?? 'any');
};

const lines: string[] = [
  '# MCP tools',
  '',
  '_Generated from the source by `scripts/gen-tool-docs.ts`. Do not edit by hand._',
  '',
  `ClientHunt defines ${CORE_TOOLS.length} product tools plus 2 proposed additions pending approval (\`get_account_usage\`, \`delete_prospect\`). Discovery tools are listed only when their data provider is configured.`,
  'Inputs are snake_case and validated strictly (unknown fields are rejected). Outputs are returned as `structuredContent` (camelCase) and as JSON text.',
  '',
  'Errors come back as tool results with `isError: true` and a JSON body `{ "error": { "code", "message", "details?" } }`.',
  'Codes: `UNAUTHENTICATED`, `FEATURE_NOT_IN_PLAN`, `USAGE_LIMIT_REACHED`, `STORAGE_LIMIT_REACHED`, `RATE_LIMITED`, `VALIDATION_ERROR`, `NOT_FOUND`, `PROVIDER_NOT_CONFIGURED`, `PROVIDER_ERROR`, `ROBOTS_DISALLOWED`, `FETCH_BLOCKED`, `FETCH_FAILED`, `INTERNAL_ERROR`.',
  '',
  '| Tool | Plan feature | Usage counted | readOnly | destructive | openWorld |',
  '|---|---|---|---|---|---|',
  ...ALL_TOOLS.map((t) => `| \`${t.name}\` | ${t.feature ?? '(any signed-in user)'} | ${t.meter ? `1 \`${t.meter.meter}\`` : t.name === 'verify_business_contacts' ? '1 `contact_verifications` per email' : t.name.includes('search') && t.feature ? '1 `searches`' : 'none'} | ${metadataFor(t.name).annotations.readOnlyHint} | ${metadataFor(t.name).annotations.destructiveHint} | ${metadataFor(t.name).annotations.openWorldHint} |`),
  '',
];

for (const t of ALL_TOOLS) {
  const input = z.toJSONSchema(t.input, { io: 'input' }) as JS;
  const output = z.toJSONSchema(t.output, { io: 'output' }) as JS;
  const m = metadataFor(t.name);
  lines.push(`## ${t.name}`, '', `**${m.title}.** ${m.description}`, '');
  const props = Object.entries(input.properties ?? {});
  if (props.length) {
    lines.push('| Input | Type | Required | Notes |', '|---|---|---|---|');
    for (const [k, s] of props) {
      const notes = [s.description, s.default !== undefined ? `default ${JSON.stringify(s.default)}` : '', s.minimum !== undefined || s.maximum !== undefined ? `range ${s.minimum ?? ''}..${s.maximum ?? ''}` : '']
        .filter(Boolean)
        .join('; ');
      lines.push(`| \`${k}\` | ${typeOf(s)} | ${input.required?.includes(k) ? 'yes' : 'no'} | ${notes} |`);
    }
  } else lines.push('No inputs.');
  lines.push('', `Output fields: ${Object.keys(output.properties ?? {}).map((k) => `\`${k}\``).join(', ')}`, '');
}

writeFileSync(new URL('../docs/MCP_TOOLS.md', import.meta.url), lines.join('\n'));
console.log(`wrote docs/MCP_TOOLS.md (${ALL_TOOLS.length} tools)`);
