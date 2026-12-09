import { randomUUID } from 'node:crypto';
import type { OpportunitySearch, Prospect, ProspectStatus, SearchResultItem } from '../domain/types.js';
import { AppError, Errors } from '../lib/errors.js';
import type { OutreachRepository, ProspectRepository, SearchRepository } from '../repositories/repositories.js';
import type { Entitlement } from '../subscriptions/subscriptions.js';

export function domainKeyOf(website: string | undefined): string | undefined {
  if (!website) return undefined;
  try {
    const url = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`);
    return url.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  } catch {
    return undefined;
  }
}

export interface SaveProspectInput {
  businessName?: string;
  website?: string;
  location?: string;
  industry?: string;
  tags?: string[];
  notes?: string;
  status?: ProspectStatus;
  fromSearch?: { searchId: string; resultId: string };
}

export class ProspectService {
  constructor(
    private readonly prospects: ProspectRepository,
    private readonly searches: SearchRepository,
    private readonly outreach: OutreachRepository,
    /** Looks up a saved search result, re-fetching details when only its ID was stored. */
    private readonly resolveResult?: (userId: string, searchId: string, resultId: string) => Promise<SearchResultItem | undefined>,
  ) {}

  /** Permanently removes a prospect and everything attached to it. */
  async delete(userId: string, id: string) {
    const p = await this.get(userId, id);
    const removed = await this.outreach.deleteForProspect(userId, p.id);
    await this.prospects.delete(userId, p.id);
    return { prospectId: p.id, businessName: p.businessName, deletedDrafts: removed.drafts, deletedEvents: removed.events };
  }

  async save(userId: string, ent: Entitlement, input: SaveProspectInput): Promise<{ prospect: Prospect; duplicate: boolean }> {
    let fromResult: SearchResultItem | undefined;
    if (input.fromSearch) {
      const search: OpportunitySearch | undefined = await this.searches.get(userId, input.fromSearch.searchId);
      if (!search) throw Errors.notFound('Search');
      const item = this.resolveResult
        ? await this.resolveResult(userId, input.fromSearch.searchId, input.fromSearch.resultId)
        : (search.results.find((r) => r.resultId === input.fromSearch!.resultId) as SearchResultItem | undefined);
      if (!item || !('name' in item)) throw Errors.notFound('Business search result');
      fromResult = item;
    }

    const businessName = input.businessName ?? fromResult?.name;
    if (!businessName) throw Errors.validation('business_name is required unless from_search is given');
    const website = input.website ?? fromResult?.website;
    const location = input.location ?? fromResult?.location;
    const domainKey = domainKeyOf(website);
    if (website && !domainKey) throw Errors.validation('website is not a valid URL or domain');

    const existing = domainKey
      ? await this.prospects.findByDomainKey(userId, domainKey)
      : await this.prospects.findByNameAndLocation(userId, businessName, location);
    if (existing) return { prospect: existing, duplicate: true };

    const count = await this.prospects.count(userId);
    if (count >= ent.plan.maxSavedProspects) {
      throw new AppError(
        'STORAGE_LIMIT_REACHED',
        `Your account can store up to ${ent.plan.maxSavedProspects} prospects. Delete prospects you no longer need to save new ones.`,
        { saved: count, limit: ent.plan.maxSavedProspects, currentPlan: ent.plan.id },
      );
    }

    const now = new Date().toISOString();
    const prospect: Prospect = {
      id: randomUUID(),
      userId,
      businessName,
      status: input.status ?? 'new',
      tags: [...new Set(input.tags ?? [])],
      findings: [],
      contacts: [],
      sourceUrls: fromResult ? [fromResult.sourceUrl] : [],
      createdAt: now,
      updatedAt: now,
      ...(website ? { website: /^https?:\/\//i.test(website) ? website : `https://${website}` } : {}),
      ...(domainKey ? { domainKey } : {}),
      ...(location ? { location } : {}),
      ...(input.industry ?? fromResult?.category ? { industry: (input.industry ?? fromResult?.category)! } : {}),
      ...(input.notes ? { notes: input.notes } : {}),
    };
    return { prospect: await this.prospects.create(prospect), duplicate: false };
  }

  async get(userId: string, id: string) {
    const p = await this.prospects.get(userId, id);
    if (!p) throw Errors.notFound('Prospect');
    return p;
  }

  list(userId: string, filter: { status?: ProspectStatus; tag?: string; minScore?: number }, page: { limit: number; offset: number }) {
    return this.prospects.list(userId, filter, page);
  }

  async setScore(p: Prospect, value: number, insufficientEvidence: boolean) {
    p.score = { value, computedAt: new Date().toISOString(), insufficientEvidence };
    if ((p.status === 'new' || p.status === 'researching') && !insufficientEvidence && value >= 55) p.status = 'qualified';
    p.updatedAt = new Date().toISOString();
    await this.prospects.update(p);
  }

  async setStatus(p: Prospect, status: ProspectStatus) {
    p.status = status;
    p.updatedAt = new Date().toISOString();
    await this.prospects.update(p);
  }

  async exportCsv(
    userId: string,
    ent: Entitlement,
    filter: { status?: ProspectStatus; tag?: string; minScore?: number; ids?: string[] },
    includeContacts: boolean,
  ) {
    const { items, total } = await this.prospects.list(userId, filter, { limit: ent.plan.maxExportRows, offset: 0 });
    const header = ['business_name', 'website', 'location', 'industry', 'status', 'score', 'tags', 'top_findings', 'source_urls'];
    if (includeContacts) header.push('emails', 'phones', 'contact_forms');
    const rows = items.map((p) => {
      const issues = p.findings.filter((f) => f.kind !== 'observation').slice(0, 5);
      const row = [
        p.businessName,
        p.website ?? '',
        p.location ?? '',
        p.industry ?? '',
        p.status,
        p.score ? String(p.score.value) : '',
        p.tags.join('; '),
        issues.map((f) => f.summary).join(' | '),
        p.sourceUrls.join(' '),
      ];
      if (includeContacts) {
        row.push(
          p.contacts.filter((c) => c.type === 'email').map((c) => c.value).join('; '),
          p.contacts.filter((c) => c.type === 'phone').map((c) => c.value).join('; '),
          p.contacts.filter((c) => c.type === 'contact_form').map((c) => c.value).join('; '),
        );
      }
      return row;
    });
    const csv = [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
    return { csv, rowCount: items.length, totalMatching: total, truncated: total > items.length };
  }
}

/** Quotes a CSV cell and neutralises spreadsheet formula injection. */
export function csvCell(value: string): string {
  let v = value;
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return `"${v.replace(/"/g, '""')}"`;
}
