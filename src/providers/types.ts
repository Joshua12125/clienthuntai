import type { JobResultItem, SearchResultItem } from '../domain/types.js';

/**
 * Provider contracts. Each external capability sits behind one of these so a
 * vendor can be swapped without touching services or tools. A capability with
 * no configured provider is `null` in the registry and the tool reports
 * PROVIDER_NOT_CONFIGURED instead of returning invented data.
 */

export interface BusinessSearchQuery {
  services: string[];
  industry?: string;
  location?: string;
  keywords?: string[];
  limit: number;
}

export type BusinessResult = Omit<SearchResultItem, 'resultId'> & {
  providerRef: string;
  /** 'ids_only' when the provider's terms forbid storing anything but its IDs. */
  retention: 'store' | 'ids_only';
};

export interface BusinessSearchProvider {
  readonly name: string;
  /** Credit line the provider requires wherever its data is shown. */
  readonly attribution: string;
  readonly retention: 'store' | 'ids_only';
  searchBusinesses(q: BusinessSearchQuery): Promise<BusinessResult[]>;
  /** Re-fetches results by provider ID (needed when only IDs may be stored). */
  getByRefs?(refs: string[]): Promise<BusinessResult[]>;
}

/** One or more business providers behind a single entry point. */
export interface BusinessSearchService {
  readonly providerNames: string[];
  search(q: BusinessSearchQuery): Promise<{ items: BusinessResult[]; attribution: string[] }>;
  hydrate(provider: string, refs: string[]): Promise<BusinessResult[]>;
}

export interface JobSearchQuery {
  skills: string[];
  keywords?: string[];
  remoteOnly?: boolean;
  postedWithinDays?: number;
  limit: number;
}

export type JobResult = Omit<JobResultItem, 'resultId'>;

/** One job board. */
export interface JobSearchProvider {
  readonly name: string;
  /** Credit line the board requires wherever its jobs are shown. */
  readonly attribution: string;
  searchJobs(q: JobSearchQuery): Promise<JobResult[]>;
}

/** All configured job boards behind one entry point. */
export interface JobSearchService {
  readonly providerNames: string[];
  search(q: JobSearchQuery): Promise<{ items: JobResult[]; attribution: string[] }>;
}

export interface EmailVerificationResult {
  email: string;
  status: 'deliverable' | 'undeliverable' | 'unknown';
  note: string;
}

export interface EmailVerificationProvider {
  readonly name: string;
  verify(emails: string[]): Promise<EmailVerificationResult[]>;
}

export interface FetchedPage {
  requestedUrl: string;
  finalUrl: string;
  status: number;
  contentType: string;
  html: string;
  responseTimeMs: number;
  truncated: boolean;
  fetchedAt: string;
}

export interface WebPageFetcher {
  /** Fetches a public page, honoring robots.txt. Throws AppError on blocked or failed fetches. */
  fetchPage(url: string): Promise<FetchedPage>;
}

export interface MxResolver {
  resolveMx(domain: string): Promise<{ exchange: string; priority: number }[]>;
}

export interface ProviderRegistry {
  businessSearch: BusinessSearchService | null;
  jobSearch: JobSearchService | null;
  emailVerification: EmailVerificationProvider | null;
  webFetcher: WebPageFetcher;
  mx: MxResolver;
}
