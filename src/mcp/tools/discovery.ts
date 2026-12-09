import { z } from 'zod';
import type { OpportunitySearch } from '../../domain/types.js';
import { defineTool } from '../toolRunner.js';
import { BusinessResultOut, Id, JobResultOut, SearchStatusEnum, ServiceCategory, ShortText, strictInput } from '../schemas.js';

const businessQueryShape = {
  services: z.array(ServiceCategory).min(1).max(6).describe('Services the freelancer offers; used to find businesses that may need them'),
  industry: ShortText(100).optional().describe('Target industry, e.g. "dental clinics"'),
  location: ShortText(150).optional().describe('City, region or country'),
  keywords: z.array(ShortText(60)).max(10).optional(),
  limit: z.number().int().min(1).max(50).default(10),
};

const jobQueryShape = {
  skills: z.array(ShortText(60)).min(1).max(10).describe('Skills to match, e.g. ["shopify", "seo"]'),
  keywords: z.array(ShortText(60)).max(10).optional(),
  remote_only: z.boolean().default(true),
  posted_within_days: z.number().int().min(1).max(60).default(14),
  limit: z.number().int().min(1).max(50).default(10),
};

const SearchSummary = z.object({
  searchId: z.string(),
  kind: z.enum(['businesses', 'jobs']),
  status: SearchStatusEnum,
  createdAt: z.string(),
  updatedAt: z.string(),
  resultCount: z.number(),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
});

function summary(s: OpportunitySearch) {
  return {
    searchId: s.id,
    kind: s.kind,
    status: s.status,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    resultCount: s.results.length,
    ...(s.error ? { error: s.error } : {}),
  };
}

export const discoveryTools = [
  defineTool({
    name: 'create_opportunity_search',
    requiresAnyProvider: ['businessSearch', 'jobSearch'],
    input: strictInput({
      kind: z.enum(['businesses', 'jobs']),
      business_query: strictInput(businessQueryShape).optional(),
      job_query: strictInput(jobQueryShape).optional(),
    }).refine((v) => (v.kind === 'businesses' ? !!v.business_query : !!v.job_query), {
      message: 'Provide business_query for kind=businesses or job_query for kind=jobs',
    }),
    output: SearchSummary,
    feature: 'async_opportunity_search',
    handler: async (args, ctx) => {
      const { discovery } = ctx.deps.services;
      const limit = Math.min((args.business_query ?? args.job_query)!.limit, ctx.ent.plan.maxResultsPerSearch);
      // Check the provider before charging.
      if (args.kind === 'businesses') discovery.assertBusinessProvider();
      else discovery.assertJobProvider();
      const r = await ctx.reserve('searches', 1);
      await ctx.commitNow(r);
      const onFailed = () => ctx.deps.usage.refund(r, 'search_failed');
      const s =
        args.kind === 'businesses'
          ? await discovery.createSearch(ctx.user.userId, 'businesses', { ...args.business_query!, limit }, onFailed)
          : await discovery.createSearch(
              ctx.user.userId,
              'jobs',
              {
                skills: args.job_query!.skills,
                remoteOnly: args.job_query!.remote_only,
                postedWithinDays: args.job_query!.posted_within_days,
                limit,
                ...(args.job_query!.keywords ? { keywords: args.job_query!.keywords } : {}),
              },
              onFailed,
            );
      return summary(s);
    },
  }),

  defineTool({
    name: 'search_businesses',
    requiresAnyProvider: ['businessSearch'],
    input: strictInput(businessQueryShape),
    output: z.object({
      searchId: z.string(),
      results: z.array(BusinessResultOut),
      capped: z.boolean(),
      attribution: z.array(z.string()).describe('Data source attribution to show with these results'),
    }),
    feature: 'business_discovery',
    handler: async (args, ctx) => {
      const { discovery } = ctx.deps.services;
      discovery.assertBusinessProvider();
      await ctx.reserve('searches', 1);
      const limit = Math.min(args.limit, ctx.ent.plan.maxResultsPerSearch);
      const s = await discovery.searchBusinesses(ctx.user.userId, { ...args, limit });
      return { searchId: s.id, results: s.results as z.infer<typeof BusinessResultOut>[], capped: limit < args.limit, attribution: s.attribution ?? [] };
    },
  }),

  defineTool({
    name: 'search_freelance_jobs',
    requiresAnyProvider: ['jobSearch'],
    input: strictInput(jobQueryShape),
    output: z.object({
      searchId: z.string(),
      results: z.array(JobResultOut),
      capped: z.boolean(),
      attribution: z.array(z.string()).describe('Job board attribution to show with these results; link each job to its url'),
    }),
    feature: 'job_discovery',
    handler: async (args, ctx) => {
      const { discovery } = ctx.deps.services;
      discovery.assertJobProvider();
      await ctx.reserve('searches', 1);
      const limit = Math.min(args.limit, ctx.ent.plan.maxResultsPerSearch);
      const s = await discovery.searchJobs(ctx.user.userId, {
        skills: args.skills,
        remoteOnly: args.remote_only,
        postedWithinDays: args.posted_within_days,
        limit,
        ...(args.keywords ? { keywords: args.keywords } : {}),
      });
      return { searchId: s.id, results: s.results as z.infer<typeof JobResultOut>[], capped: limit < args.limit, attribution: s.attribution ?? [] };
    },
  }),

  defineTool({
    name: 'get_search_status',
    input: strictInput({ search_id: Id }),
    output: SearchSummary,
    handler: async (args, ctx) => summary(await ctx.deps.services.discovery.get(ctx.user.userId, args.search_id)),
  }),

  defineTool({
    name: 'get_search_results',
    input: strictInput({
      search_id: Id,
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(50).default(20),
    }),
    output: z.object({
      searchId: z.string(),
      status: SearchStatusEnum,
      kind: z.enum(['businesses', 'jobs']),
      total: z.number(),
      offset: z.number(),
      businesses: z.array(BusinessResultOut),
      jobs: z.array(JobResultOut),
      attribution: z.array(z.string()),
      unavailable: z.number().describe('Results whose details the provider could not return now'),
    }),
    handler: async (args, ctx) => {
      const { discovery } = ctx.deps.services;
      const s = await discovery.get(ctx.user.userId, args.search_id);
      // Providers that forbid storing their data are re-read for this page only.
      const { items: page, unavailable } = await discovery.hydrate(s.results.slice(args.offset, args.offset + args.limit));
      return {
        attribution: s.attribution ?? [],
        unavailable,
        searchId: s.id,
        status: s.status,
        kind: s.kind,
        total: s.results.length,
        offset: args.offset,
        businesses: s.kind === 'businesses' ? (page as z.infer<typeof BusinessResultOut>[]) : [],
        jobs: s.kind === 'jobs' ? (page as z.infer<typeof JobResultOut>[]) : [],
      };
    },
  }),
];
