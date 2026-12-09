import { z } from 'zod';
import { defineTool } from '../toolRunner.js';
import { ChannelEnum, HttpUrl, Id, ProspectStatusEnum, ServiceCategory, ShortText, strictInput } from '../schemas.js';

export const outreachTools = [
  defineTool({
    name: 'generate_outreach',
    input: strictInput({
      prospect_id: Id,
      channel: ChannelEnum.default('email'),
      tone: z.enum(['friendly', 'professional', 'concise', 'consultative']).default('professional'),
      max_words: z.number().int().min(40).max(300).default(140),
      freelancer: strictInput({
        name: ShortText(100),
        services: z.array(ServiceCategory).min(1).max(12),
        portfolio_url: HttpUrl.optional(),
        offer: ShortText(300).optional().describe('A specific, honest offer, e.g. "free 15-minute site review"'),
      }),
    }),
    output: z.object({
      mode: z.literal('host_composed'),
      prospect: z.object({
        id: z.string(),
        businessName: z.string(),
        website: z.string().optional(),
        industry: z.string().optional(),
        location: z.string().optional(),
      }),
      suggestedRecipient: z.object({ type: z.string(), value: z.string(), sourceUrl: z.string() }).nullable(),
      groundedFacts: z.array(
        z.object({
          findingId: z.string(),
          fact: z.string(),
          evidence: z.string(),
          sourceUrl: z.string(),
          category: z.string(),
          confidence: z.string(),
        }),
      ),
      freelancer: z.object({
        name: z.string(),
        services: z.array(z.string()),
        portfolioUrl: z.string().optional(),
        offer: z.string().optional(),
      }),
      channel: ChannelEnum,
      tone: z.string(),
      maxWords: z.number(),
      insufficientEvidence: z.boolean(),
      writingRules: z.array(z.string()),
      draft: z.null(),
    }),
    feature: 'outreach_generation',
    meter: { meter: 'outreach_drafts' },
    handler: async (args, ctx) =>
      ctx.deps.services.outreach.buildBrief(ctx.user.userId, {
        prospectId: args.prospect_id,
        channel: args.channel,
        tone: args.tone,
        maxWords: args.max_words,
        freelancer: {
          name: args.freelancer.name,
          services: args.freelancer.services,
          ...(args.freelancer.portfolio_url ? { portfolioUrl: args.freelancer.portfolio_url } : {}),
          ...(args.freelancer.offer ? { offer: args.freelancer.offer } : {}),
        },
      }),
  }),

  defineTool({
    name: 'save_outreach_draft',
    input: strictInput({
      prospect_id: Id,
      channel: ChannelEnum,
      subject: ShortText(200).optional(),
      body: z.string().trim().min(20).max(5000),
      grounded_finding_ids: z.array(Id).max(10).default([]),
    }),
    output: z.object({
      draftId: z.string(),
      prospectId: z.string(),
      status: z.literal('draft_pending_user_review'),
      createdAt: z.string(),
    }),
    feature: 'outreach_generation',
    handler: async (args, ctx) => {
      const d = await ctx.deps.services.outreach.saveDraft(ctx.user.userId, {
        prospectId: args.prospect_id,
        channel: args.channel,
        body: args.body,
        groundedFindingIds: args.grounded_finding_ids,
        ...(args.subject ? { subject: args.subject } : {}),
      });
      return { draftId: d.id, prospectId: d.prospectId, status: 'draft_pending_user_review' as const, createdAt: d.createdAt };
    },
  }),

  defineTool({
    name: 'record_outreach_event',
    input: strictInput({
      prospect_id: Id,
      event_type: z.enum(['sent_manually', 'replied', 'bounced', 'meeting_booked', 'not_interested', 'follow_up_scheduled', 'note']),
      draft_id: Id.optional(),
      occurred_at: z.iso.datetime().optional(),
      note: ShortText(1000).optional(),
    }),
    output: z.object({ eventId: z.string(), prospectId: z.string(), eventType: z.string(), occurredAt: z.string(), prospectStatus: ProspectStatusEnum }),
    feature: 'outreach_tracking',
    handler: async (args, ctx) => {
      const { event, prospectStatus } = await ctx.deps.services.outreach.recordEvent(ctx.user.userId, {
        prospectId: args.prospect_id,
        type: args.event_type,
        ...(args.draft_id ? { draftId: args.draft_id } : {}),
        ...(args.occurred_at ? { occurredAt: args.occurred_at } : {}),
        ...(args.note ? { note: args.note } : {}),
      });
      return { eventId: event.id, prospectId: event.prospectId, eventType: event.type, occurredAt: event.occurredAt, prospectStatus };
    },
  }),
];
