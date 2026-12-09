import { z } from 'zod';
import type { PageSignals } from '../../providers/website/analyzer.js';
import { scoreProspect } from '../../services/scoring.js';
import { defineTool } from '../toolRunner.js';
import { ContactOut, FindingOut, HttpUrl, Id, PageSummaryOut, ServiceCategory, strictInput } from '../schemas.js';

const targetShape = {
  url: HttpUrl.optional().describe("The business's own website URL"),
  prospect_id: Id.optional().describe('A saved prospect; results are attached to it'),
};
const needsTarget = (v: { url?: string | undefined; prospect_id?: string | undefined }) => !!v.url || !!v.prospect_id;
const targetMsg = { message: 'Provide url or prospect_id' };

const pageSummary = (p: PageSignals) => ({
  url: p.url,
  status: p.status,
  https: p.https,
  responseTimeMs: p.responseTimeMs,
  title: p.title,
  metaDescription: p.metaDescription,
  platformHints: p.platformHints,
  analyticsHints: p.analyticsHints,
  socialLinks: p.socialLinks,
  wordCount: p.wordCount,
  truncated: p.truncated,
});

const SkippedOut = z.array(z.object({ url: z.string(), reason: z.string() }));

export const intelligenceTools = [
  defineTool({
    name: 'research_business',
    input: strictInput({ ...targetShape, depth: z.enum(['basic', 'deep']).default('basic') }).refine(needsTarget, targetMsg),
    output: z.object({
      prospectId: z.string().optional(),
      pages: z.array(PageSummaryOut),
      findings: z.array(FindingOut),
      skippedPages: SkippedOut,
    }),
    feature: 'website_research',
    meter: { meter: 'research_runs' },
    handler: async (args, ctx) => {
      if (args.depth === 'deep') ctx.requireFeature('deep_research');
      const r = await ctx.deps.services.research.research(ctx.user.userId, {
        depth: args.depth,
        ...(args.url ? { url: args.url } : {}),
        ...(args.prospect_id ? { prospectId: args.prospect_id } : {}),
      });
      return { ...r, pages: r.pages.map(pageSummary) };
    },
  }),

  defineTool({
    name: 'analyze_business_pain_points',
    input: strictInput(targetShape).refine(needsTarget, targetMsg),
    output: z.object({ prospectId: z.string().optional(), analyzedUrl: z.string(), findings: z.array(FindingOut) }),
    feature: 'pain_point_analysis',
    meter: { meter: 'research_runs' },
    handler: async (args, ctx) =>
      ctx.deps.services.research.painPoints(ctx.user.userId, {
        ...(args.url ? { url: args.url } : {}),
        ...(args.prospect_id ? { prospectId: args.prospect_id } : {}),
      }),
  }),

  defineTool({
    name: 'find_business_contacts',
    input: strictInput(targetShape).refine(needsTarget, targetMsg),
    output: z.object({
      prospectId: z.string().optional(),
      contacts: z.array(ContactOut),
      personalEmailsOmitted: z.number().describe('Email addresses that looked like an individual person\'s and were not returned'),
      pagesChecked: z.array(z.string()),
      skippedPages: SkippedOut,
    }),
    feature: 'contact_discovery',
    meter: { meter: 'contact_lookups' },
    handler: async (args, ctx) =>
      ctx.deps.services.research.contacts(ctx.user.userId, {
        ...(args.url ? { url: args.url } : {}),
        ...(args.prospect_id ? { prospectId: args.prospect_id } : {}),
      }),
  }),

  defineTool({
    name: 'verify_business_contacts',
    input: strictInput({
      emails: z.array(z.string().trim().max(254)).min(1).max(25).optional(),
      prospect_id: Id.optional().describe('Verify all emails saved on this prospect'),
    }).refine((v) => !!v.emails || !!v.prospect_id, { message: 'Provide emails or prospect_id' }),
    output: z.object({
      prospectId: z.string().optional(),
      results: z.array(
        z.object({
          email: z.string(),
          status: z.enum(['syntax_invalid', 'no_mail_server', 'mail_server_found', 'deliverable', 'undeliverable', 'unknown']),
          method: z.enum(['syntax', 'mx_lookup', 'provider']),
          note: z.string(),
        }),
      ),
    }),
    feature: 'contact_verification',
    handler: async (args, ctx) => {
      const { verification, prospects } = ctx.deps.services;
      let count = args.emails ? new Set(args.emails.map((e) => e.toLowerCase())).size : 0;
      if (!args.emails && args.prospect_id) {
        const p = await prospects.get(ctx.user.userId, args.prospect_id);
        count = p.contacts.filter((c) => c.type === 'email').length;
      }
      if (count > 0) await ctx.reserve('contact_verifications', count);
      return verification.verify(ctx.user.userId, {
        ...(args.emails ? { emails: args.emails } : {}),
        ...(args.prospect_id ? { prospectId: args.prospect_id } : {}),
      });
    },
  }),

  defineTool({
    name: 'score_opportunity',
    input: strictInput({
      prospect_id: Id,
      freelancer_services: z.array(ServiceCategory).min(1).max(12),
    }),
    output: z.object({
      prospectId: z.string(),
      score: z.number(),
      grade: z.enum(['A', 'B', 'C', 'D']),
      insufficientEvidence: z.boolean(),
      breakdown: z.array(
        z.object({
          component: z.string(),
          points: z.number(),
          max: z.number(),
          reasons: z.array(
            z.object({ text: z.string(), findingId: z.string().optional(), contactId: z.string().optional(), sourceUrl: z.string().optional() }),
          ),
        }),
      ),
      missingEvidence: z.array(z.string()),
    }),
    feature: 'opportunity_scoring',
    handler: async (args, ctx) => {
      const { prospects } = ctx.deps.services;
      const p = await prospects.get(ctx.user.userId, args.prospect_id);
      const result = scoreProspect(p, args.freelancer_services);
      await prospects.setScore(p, result.score, result.insufficientEvidence);
      return result;
    },
  }),
];
