import { z } from 'zod';
import type { Prospect } from '../../domain/types.js';
import { USAGE_METERS } from '../../subscriptions/plans.js';
import { defineTool } from '../toolRunner.js';
import { ContactOut, FindingOut, Id, ProspectStatusEnum, ProspectSummaryOut, ShortText, strictInput } from '../schemas.js';

const summarize = (p: Prospect) => ({
  id: p.id,
  businessName: p.businessName,
  status: p.status,
  tags: p.tags,
  findingCount: p.findings.length,
  contactCount: p.contacts.length,
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
  ...(p.website ? { website: p.website } : {}),
  ...(p.location ? { location: p.location } : {}),
  ...(p.industry ? { industry: p.industry } : {}),
  ...(p.score ? { score: p.score } : {}),
});

export const prospectTools = [
  defineTool({
    name: 'save_prospect',
    input: strictInput({
      business_name: ShortText(200).optional(),
      website: z.string().trim().max(2048).optional().describe('URL or bare domain'),
      location: ShortText(150).optional(),
      industry: ShortText(100).optional(),
      tags: z.array(ShortText(40)).max(20).optional(),
      notes: z.string().trim().max(2000).optional(),
      from_search: strictInput({ search_id: Id, result_id: Id }).optional(),
    }).refine((v) => !!v.business_name || !!v.from_search, { message: 'Provide business_name or from_search' }),
    output: z.object({ duplicate: z.boolean(), prospect: ProspectSummaryOut }),
    feature: 'prospect_management',
    handler: async (args, ctx) => {
      const { prospect, duplicate } = await ctx.deps.services.prospects.save(ctx.user.userId, ctx.ent, {
        ...(args.business_name ? { businessName: args.business_name } : {}),
        ...(args.website ? { website: args.website } : {}),
        ...(args.location ? { location: args.location } : {}),
        ...(args.industry ? { industry: args.industry } : {}),
        ...(args.tags ? { tags: args.tags } : {}),
        ...(args.notes ? { notes: args.notes } : {}),
        ...(args.from_search ? { fromSearch: { searchId: args.from_search.search_id, resultId: args.from_search.result_id } } : {}),
      });
      return { duplicate, prospect: summarize(prospect) };
    },
  }),

  defineTool({
    name: 'list_saved_prospects',
    input: strictInput({
      status: ProspectStatusEnum.optional(),
      tag: ShortText(40).optional(),
      min_score: z.number().int().min(0).max(100).optional(),
      include_details: z.boolean().default(false),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(100).default(25),
    }),
    output: z.object({
      total: z.number(),
      offset: z.number(),
      prospects: z.array(
        ProspectSummaryOut.extend({ findings: z.array(FindingOut).optional(), contacts: z.array(ContactOut).optional(), notes: z.string().optional() }),
      ),
    }),
    feature: 'prospect_management',
    handler: async (args, ctx) => {
      const { items, total } = await ctx.deps.services.prospects.list(
        ctx.user.userId,
        {
          ...(args.status ? { status: args.status } : {}),
          ...(args.tag ? { tag: args.tag } : {}),
          ...(args.min_score !== undefined ? { minScore: args.min_score } : {}),
        },
        { limit: args.limit, offset: args.offset },
      );
      return {
        total,
        offset: args.offset,
        prospects: items.map((p) => ({
          ...summarize(p),
          ...(args.include_details ? { findings: p.findings, contacts: p.contacts, ...(p.notes ? { notes: p.notes } : {}) } : {}),
        })),
      };
    },
  }),

  defineTool({
    name: 'export_prospects',
    input: strictInput({
      prospect_ids: z.array(Id).min(1).max(1000).optional(),
      status: ProspectStatusEnum.optional(),
      tag: ShortText(40).optional(),
      min_score: z.number().int().min(0).max(100).optional(),
      include_contacts: z.boolean().default(true),
    }),
    output: z.object({
      filename: z.string(),
      mimeType: z.literal('text/csv'),
      rowCount: z.number(),
      totalMatching: z.number(),
      truncated: z.boolean(),
      csv: z.string(),
    }),
    feature: 'csv_export',
    meter: { meter: 'exports' },
    handler: async (args, ctx) => {
      const out = await ctx.deps.services.prospects.exportCsv(
        ctx.user.userId,
        ctx.ent,
        {
          ...(args.prospect_ids ? { ids: args.prospect_ids } : {}),
          ...(args.status ? { status: args.status } : {}),
          ...(args.tag ? { tag: args.tag } : {}),
          ...(args.min_score !== undefined ? { minScore: args.min_score } : {}),
        },
        args.include_contacts,
      );
      return { filename: `clienthunt-prospects-${new Date().toISOString().slice(0, 10)}.csv`, mimeType: 'text/csv' as const, ...out };
    },
  }),
];

export const deleteTools = [
  defineTool({
    name: 'delete_prospect',
    input: strictInput({ prospect_id: Id }),
    output: z.object({ prospectId: z.string(), businessName: z.string(), deletedDrafts: z.number(), deletedEvents: z.number() }),
    feature: 'prospect_management',
    handler: async (args, ctx) => ctx.deps.services.prospects.delete(ctx.user.userId, args.prospect_id),
  }),
];

/** Proposed 17th tool (pending approval): lets users see their plan and remaining credits. */
export const accountTools = [
  defineTool({
    name: 'get_account_usage',
    input: strictInput({}),
    output: z.object({
      plan: z.enum(['free', 'pro', 'premium']),
      planName: z.string(),
      subscriptionStatus: z.string(),
      downgradedFromLapsedPlan: z.boolean(),
      periodStart: z.string(),
      periodEnd: z.string(),
      usage: z.record(z.enum(USAGE_METERS), z.object({ used: z.number(), limit: z.number(), remaining: z.number() })),
      savedProspects: z.object({ used: z.number(), limit: z.number() }),
      features: z.array(z.string()),
    }),
    handler: async (_args, ctx) => {
      const { ent } = ctx;
      return {
        plan: ent.plan.id,
        planName: ent.plan.name,
        subscriptionStatus: ent.subscription.status,
        downgradedFromLapsedPlan: ent.downgradedFromLapsedPlan,
        periodStart: ent.periodStart.toISOString(),
        periodEnd: ent.periodEnd.toISOString(),
        usage: (await ctx.deps.usage.summary(ent)) as Record<(typeof USAGE_METERS)[number], { used: number; limit: number; remaining: number }>,
        savedProspects: { used: await ctx.deps.repos.prospects.count(ctx.user.userId), limit: ent.plan.maxSavedProspects },
        features: [...ent.plan.features],
      };
    },
  }),
];
