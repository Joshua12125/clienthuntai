/** Core domain records. Every factual item carries the URL it came from. */

export const SERVICE_CATEGORIES = [
  'web_design',
  'web_development',
  'ecommerce',
  'seo',
  'social_media',
  'digital_marketing',
  'paid_ads',
  'automation',
  'graphic_design',
  'analytics',
  'email_marketing',
  'other',
] as const;
export type ServiceCategory = (typeof SERVICE_CATEGORIES)[number];

export interface Finding {
  id: string;
  kind: 'observation' | 'pain_point' | 'opportunity';
  category: ServiceCategory;
  summary: string;
  /** Exactly what was observed, e.g. "No <meta name=viewport> tag in homepage HTML". */
  evidence: string;
  sourceUrl: string;
  observedAt: string;
  confidence: 'low' | 'medium' | 'high';
  origin: 'website_analysis' | 'user_supplied' | 'search_provider';
}

export interface Contact {
  id: string;
  type: 'email' | 'phone' | 'contact_form' | 'social_profile';
  value: string;
  /** role = generic business mailbox (info@, sales@). named = looks like a person's mailbox. */
  mailboxKind?: 'role' | 'named' | 'unknown';
  sourceUrl: string;
  foundAt: string;
  verification?: {
    status: 'syntax_invalid' | 'no_mail_server' | 'mail_server_found' | 'deliverable' | 'undeliverable' | 'unknown';
    method: 'syntax' | 'mx_lookup' | 'provider';
    checkedAt: string;
    note: string;
  };
}

export type ProspectStatus = 'new' | 'researching' | 'qualified' | 'contacted' | 'replied' | 'won' | 'lost' | 'archived';

export interface Prospect {
  id: string;
  userId: string;
  businessName: string;
  website?: string;
  /** Normalized registrable host used for duplicate detection. */
  domainKey?: string;
  location?: string;
  industry?: string;
  status: ProspectStatus;
  tags: string[];
  notes?: string;
  findings: Finding[];
  contacts: Contact[];
  score?: { value: number; computedAt: string; insufficientEvidence: boolean };
  sourceUrls: string[];
  createdAt: string;
  updatedAt: string;
}

export interface SearchResultItem {
  resultId: string;
  name: string;
  website?: string;
  location?: string;
  category?: string;
  snippet?: string;
  sourceUrl: string;
  provider: string;
  /** Provider's own ID for the place, used to re-fetch details when results may not be stored. */
  providerRef?: string;
  phone?: string;
}

/**
 * What is persisted for a result from a provider whose terms forbid storing its data
 * (e.g. Foursquare pay-as-you-go: IDs only). Details are fetched again when read.
 */
export interface StoredResultRef {
  resultId: string;
  provider: string;
  providerRef: string;
  stub: true;
}

export interface JobResultItem {
  resultId: string;
  title: string;
  platform: string;
  url: string;
  company?: string;
  location?: string;
  postedAt?: string;
  budget?: string;
  snippet?: string;
  provider: string;
}

export type SearchStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface OpportunitySearch {
  id: string;
  userId: string;
  kind: 'businesses' | 'jobs';
  query: Record<string, unknown>;
  status: SearchStatus;
  results: (SearchResultItem | JobResultItem | StoredResultRef)[];
  /** Data source credits that must be shown with these results. */
  attribution?: string[];
  error?: { code: string; message: string };
  createdAt: string;
  updatedAt: string;
}

export interface OutreachDraft {
  id: string;
  userId: string;
  prospectId: string;
  channel: 'email' | 'linkedin' | 'contact_form' | 'other';
  subject?: string;
  body: string;
  groundedFindingIds: string[];
  status: 'draft_pending_user_review' | 'approved_by_user' | 'discarded';
  createdAt: string;
  updatedAt: string;
}

export interface OutreachEvent {
  id: string;
  userId: string;
  prospectId: string;
  draftId?: string;
  type: 'sent_manually' | 'replied' | 'bounced' | 'meeting_booked' | 'not_interested' | 'follow_up_scheduled' | 'note';
  occurredAt: string;
  note?: string;
  createdAt: string;
}
