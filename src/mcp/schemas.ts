import { z } from 'zod';
import { SERVICE_CATEGORIES } from '../domain/types.js';

/** Shared schema pieces. Tool inputs use snake_case; outputs return stored records in camelCase. */

export const Id = z.uuid();
export const HttpUrl = z
  .string()
  .trim()
  .max(2048)
  .refine((v) => {
    try {
      const u = new URL(v);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'must be an http(s) URL');

export const ServiceCategory = z.enum(SERVICE_CATEGORIES);
export const ShortText = (max = 200) => z.string().trim().min(1).max(max);
export const ProspectStatusEnum = z.enum(['new', 'researching', 'qualified', 'contacted', 'replied', 'won', 'lost', 'archived']);
export const ChannelEnum = z.enum(['email', 'linkedin', 'contact_form', 'other']);

export const FindingOut = z.object({
  id: z.string(),
  kind: z.enum(['observation', 'pain_point', 'opportunity']),
  category: ServiceCategory,
  summary: z.string(),
  evidence: z.string(),
  sourceUrl: z.string(),
  observedAt: z.string(),
  confidence: z.enum(['low', 'medium', 'high']),
  origin: z.enum(['website_analysis', 'user_supplied', 'search_provider']),
});

export const VerificationOut = z.object({
  status: z.enum(['syntax_invalid', 'no_mail_server', 'mail_server_found', 'deliverable', 'undeliverable', 'unknown']),
  method: z.enum(['syntax', 'mx_lookup', 'provider']),
  checkedAt: z.string(),
  note: z.string(),
});

export const ContactOut = z.object({
  id: z.string(),
  type: z.enum(['email', 'phone', 'contact_form', 'social_profile']),
  value: z.string(),
  mailboxKind: z.enum(['role', 'named', 'unknown']).optional(),
  sourceUrl: z.string(),
  foundAt: z.string(),
  verification: VerificationOut.optional(),
});

export const ProspectSummaryOut = z.object({
  id: z.string(),
  businessName: z.string(),
  website: z.string().optional(),
  location: z.string().optional(),
  industry: z.string().optional(),
  status: ProspectStatusEnum,
  tags: z.array(z.string()),
  score: z.object({ value: z.number(), computedAt: z.string(), insufficientEvidence: z.boolean() }).optional(),
  findingCount: z.number(),
  contactCount: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const BusinessResultOut = z.object({
  resultId: z.string(),
  name: z.string(),
  website: z.string().optional(),
  location: z.string().optional(),
  category: z.string().optional(),
  snippet: z.string().optional(),
  sourceUrl: z.string(),
  provider: z.string(),
  providerRef: z.string().optional(),
  phone: z.string().optional(),
});

export const JobResultOut = z.object({
  resultId: z.string(),
  title: z.string(),
  platform: z.string(),
  url: z.string(),
  company: z.string().optional(),
  location: z.string().optional(),
  postedAt: z.string().optional(),
  budget: z.string().optional(),
  snippet: z.string().optional(),
  provider: z.string(),
});

export const SearchStatusEnum = z.enum(['queued', 'running', 'completed', 'failed']);

export const PageSummaryOut = z.object({
  url: z.string(),
  status: z.number(),
  https: z.boolean(),
  responseTimeMs: z.number(),
  title: z.string().nullable(),
  metaDescription: z.string().nullable(),
  platformHints: z.array(z.string()),
  analyticsHints: z.array(z.string()),
  socialLinks: z.array(z.object({ network: z.string(), url: z.string() })),
  wordCount: z.number(),
  truncated: z.boolean(),
});

/** Strict objects reject unknown arguments instead of silently ignoring them. */
export const strictInput = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict();
