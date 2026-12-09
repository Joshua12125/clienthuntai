import { randomUUID } from 'node:crypto';
import type { Contact, Finding, Prospect } from '../domain/types.js';
import { AppError, Errors } from '../lib/errors.js';
import type { ProspectRepository } from '../repositories/repositories.js';
import type { ProviderRegistry } from '../providers/types.js';
import { extractSignals, mailboxKind, type PageSignals } from '../providers/website/analyzer.js';
import { observationsFrom, painPointsFrom } from './painPoints.js';

export interface ResearchResult {
  pages: PageSignals[];
  findings: Finding[];
  skippedPages: { url: string; reason: string }[];
}

/**
 * Business research, pain-point analysis and contact intelligence, all based on
 * pages fetched from the business's own public website.
 */
export class ResearchService {
  constructor(
    private readonly providers: ProviderRegistry,
    private readonly prospects: ProspectRepository,
    private readonly opts: { includePersonalEmails: boolean } = { includePersonalEmails: false },
  ) {}

  async resolveTarget(userId: string, input: { url?: string; prospectId?: string }): Promise<{ url: string; prospect?: Prospect }> {
    if (input.prospectId) {
      const prospect = await this.prospects.get(userId, input.prospectId);
      if (!prospect) throw Errors.notFound('Prospect');
      const url = input.url ?? prospect.website;
      if (!url) throw Errors.validation('This prospect has no website saved; pass a url');
      return { url, prospect };
    }
    if (!input.url) throw Errors.validation('Provide either url or prospect_id');
    return { url: input.url };
  }

  private async fetchSignals(url: string): Promise<PageSignals> {
    const page = await this.providers.webFetcher.fetchPage(url);
    if (!/html|text\/plain/i.test(page.contentType) && page.contentType !== '') {
      throw new AppError('FETCH_FAILED', `The URL did not return a web page (${page.contentType})`, { url });
    }
    return extractSignals(page);
  }

  /** Fetches the homepage and, for deep research, up to `extraPages` linked same-site pages. */
  async crawl(url: string, extraPages: number): Promise<{ pages: PageSignals[]; skipped: { url: string; reason: string }[] }> {
    const home = await this.fetchSignals(url);
    const pages = [home];
    const skipped: { url: string; reason: string }[] = [];
    for (const link of home.contactPageLinks.slice(0, extraPages)) {
      if (link === home.url) continue;
      try {
        pages.push(await this.fetchSignals(link));
      } catch (e) {
        skipped.push({ url: link, reason: e instanceof AppError ? e.code : 'FETCH_FAILED' });
      }
    }
    return { pages, skipped };
  }

  async research(userId: string, input: { url?: string; prospectId?: string; depth: 'basic' | 'deep' }): Promise<ResearchResult & { prospectId?: string }> {
    const target = await this.resolveTarget(userId, input);
    const { pages, skipped } = await this.crawl(target.url, input.depth === 'deep' ? 3 : 0);
    const findings = pages.flatMap((p) => observationsFrom(p));
    if (target.prospect) await this.attach(target.prospect, findings, []);
    return { pages, findings, skippedPages: skipped, ...(target.prospect ? { prospectId: target.prospect.id } : {}) };
  }

  async painPoints(userId: string, input: { url?: string; prospectId?: string }) {
    const target = await this.resolveTarget(userId, input);
    const { pages } = await this.crawl(target.url, 0);
    const home = pages[0]!;
    const findings = painPointsFrom(home);
    if (target.prospect) await this.attach(target.prospect, findings, []);
    return { analyzedUrl: home.url, findings, ...(target.prospect ? { prospectId: target.prospect.id } : {}) };
  }

  async contacts(userId: string, input: { url?: string; prospectId?: string }) {
    const target = await this.resolveTarget(userId, input);
    const { pages, skipped } = await this.crawl(target.url, 2);
    const contacts: Contact[] = [];
    const seen = new Set<string>();
    const add = (c: Omit<Contact, 'id' | 'foundAt'>) => {
      const key = `${c.type}:${c.value.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      contacts.push({ ...c, id: randomUUID(), foundAt: new Date().toISOString() });
    };
    const personal = new Set<string>();
    for (const p of pages) {
      for (const email of p.emails) {
        const kind = mailboxKind(email);
        // Data minimisation: individual people's addresses are not collected unless enabled.
        if (kind !== 'role' && !this.opts.includePersonalEmails) {
          personal.add(email);
          continue;
        }
        add({ type: 'email', value: email, mailboxKind: kind, sourceUrl: p.url });
      }
      for (const phone of p.phones) add({ type: 'phone', value: phone, sourceUrl: p.url });
      if (p.hasContactForm) add({ type: 'contact_form', value: p.url, sourceUrl: p.url });
      for (const s of p.socialLinks) add({ type: 'social_profile', value: s.url, sourceUrl: p.url });
    }
    if (target.prospect) await this.attach(target.prospect, [], contacts);
    return {
      contacts,
      personalEmailsOmitted: personal.size,
      pagesChecked: pages.map((p) => p.url),
      skippedPages: skipped,
      ...(target.prospect ? { prospectId: target.prospect.id } : {}),
    };
  }

  private async attach(prospect: Prospect, findings: Finding[], contacts: Contact[]) {
    const findingKey = (f: Finding) => `${f.kind}|${f.summary}|${f.sourceUrl}`;
    const existingF = new Set(prospect.findings.map(findingKey));
    const existingC = new Set(prospect.contacts.map((c) => `${c.type}:${c.value.toLowerCase()}`));
    prospect.findings.push(...findings.filter((f) => !existingF.has(findingKey(f))));
    prospect.contacts.push(...contacts.filter((c) => !existingC.has(`${c.type}:${c.value.toLowerCase()}`)));
    for (const u of [...findings.map((f) => f.sourceUrl), ...contacts.map((c) => c.sourceUrl)]) {
      if (!prospect.sourceUrls.includes(u)) prospect.sourceUrls.push(u);
    }
    if (prospect.status === 'new') prospect.status = 'researching';
    prospect.updatedAt = new Date().toISOString();
    await this.prospects.update(prospect);
  }
}

const EMAIL_SYNTAX = /^[a-z0-9._%+-]+@([a-z0-9-]+\.)+[a-z]{2,24}$/i;

export interface VerificationOutcome {
  email: string;
  status: NonNullable<Contact['verification']>['status'];
  method: NonNullable<Contact['verification']>['method'];
  note: string;
}

/**
 * Email checks without a paid provider: syntax and whether the domain has mail
 * servers (MX). This proves the domain can receive email, NOT that a specific
 * mailbox exists; the result says so. Mailbox-level verification is used only
 * when an email verification provider is configured.
 */
export class VerificationService {
  constructor(
    private readonly providers: ProviderRegistry,
    private readonly prospects: ProspectRepository,
  ) {}

  async verify(userId: string, input: { emails?: string[]; prospectId?: string }): Promise<{ results: VerificationOutcome[]; prospectId?: string }> {
    let emails = input.emails ?? [];
    let prospect: Prospect | undefined;
    if (input.prospectId) {
      prospect = await this.prospects.get(userId, input.prospectId);
      if (!prospect) throw Errors.notFound('Prospect');
      if (!input.emails) emails = prospect.contacts.filter((c) => c.type === 'email').map((c) => c.value);
    }
    emails = [...new Set(emails.map((e) => e.trim().toLowerCase()))];
    if (emails.length === 0) throw Errors.validation('No email addresses to verify');

    const results: VerificationOutcome[] = [];
    const mxCache = new Map<string, boolean | null>();
    for (const email of emails) {
      if (!EMAIL_SYNTAX.test(email)) {
        results.push({ email, status: 'syntax_invalid', method: 'syntax', note: 'Not a valid email address format' });
        continue;
      }
      const domain = email.split('@')[1]!;
      if (!mxCache.has(domain)) {
        try {
          const mx = await this.providers.mx.resolveMx(domain);
          mxCache.set(domain, mx.length > 0);
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          mxCache.set(domain, code === 'ENOTFOUND' || code === 'ENODATA' ? false : null);
        }
      }
      const hasMx = mxCache.get(domain);
      results.push(
        hasMx === true
          ? { email, status: 'mail_server_found', method: 'mx_lookup', note: 'Domain accepts email. The specific mailbox was not checked.' }
          : hasMx === false
            ? { email, status: 'no_mail_server', method: 'mx_lookup', note: 'Domain has no mail servers; email will not be delivered' }
            : { email, status: 'unknown', method: 'mx_lookup', note: 'DNS lookup failed; try again later' },
      );
    }

    const provider = this.providers.emailVerification;
    if (provider) {
      const toCheck = results.filter((r) => r.status === 'mail_server_found').map((r) => r.email);
      if (toCheck.length) {
        const deep = await provider.verify(toCheck);
        for (const d of deep) {
          const r = results.find((x) => x.email === d.email);
          if (r) Object.assign(r, { status: d.status, method: 'provider', note: d.note });
        }
      }
    }

    if (prospect) {
      const checkedAt = new Date().toISOString();
      for (const c of prospect.contacts) {
        const r = results.find((x) => c.type === 'email' && x.email === c.value.toLowerCase());
        if (r) c.verification = { status: r.status, method: r.method, checkedAt, note: r.note };
      }
      prospect.updatedAt = checkedAt;
      await this.prospects.update(prospect);
    }
    return { results, ...(prospect ? { prospectId: prospect.id } : {}) };
  }
}
