import { randomUUID } from 'node:crypto';
import type { OutreachDraft, OutreachEvent, Prospect, ServiceCategory } from '../domain/types.js';
import { Errors } from '../lib/errors.js';
import type { OutreachRepository } from '../repositories/repositories.js';
import type { ProspectService } from './prospects.js';

export interface FreelancerProfile {
  name: string;
  services: ServiceCategory[];
  portfolioUrl?: string;
  offer?: string;
}

/**
 * Outreach generation in "host-composed" mode: the server assembles a grounded
 * brief from stored, sourced findings, and the user's AI assistant writes the
 * draft from it. The draft is saved back with save_outreach_draft. Nothing is
 * ever sent by this server.
 */
export class OutreachService {
  constructor(
    private readonly repo: OutreachRepository,
    private readonly prospects: ProspectService,
  ) {}

  async buildBrief(
    userId: string,
    input: { prospectId: string; channel: OutreachDraft['channel']; tone: string; maxWords: number; freelancer: FreelancerProfile },
  ) {
    const p: Prospect = await this.prospects.get(userId, input.prospectId);
    const issues = p.findings.filter((f) => f.kind !== 'observation');
    const relevant = issues
      .filter((f) => input.freelancer.services.includes(f.category))
      .concat(issues.filter((f) => !input.freelancer.services.includes(f.category)))
      .slice(0, 5);

    const recipient =
      p.contacts.find((c) => c.type === 'email' && c.mailboxKind === 'role') ??
      p.contacts.find((c) => c.type === 'email') ??
      p.contacts.find((c) => c.type === 'contact_form');

    return {
      mode: 'host_composed' as const,
      prospect: {
        id: p.id,
        businessName: p.businessName,
        ...(p.website ? { website: p.website } : {}),
        ...(p.industry ? { industry: p.industry } : {}),
        ...(p.location ? { location: p.location } : {}),
      },
      suggestedRecipient: recipient ? { type: recipient.type, value: recipient.value, sourceUrl: recipient.sourceUrl } : null,
      groundedFacts: relevant.map((f) => ({
        findingId: f.id,
        fact: f.summary,
        evidence: f.evidence,
        sourceUrl: f.sourceUrl,
        category: f.category,
        confidence: f.confidence,
      })),
      freelancer: input.freelancer,
      channel: input.channel,
      tone: input.tone,
      maxWords: input.maxWords,
      insufficientEvidence: relevant.length === 0,
      writingRules: [
        'Use only the grounded facts listed; do not add claims about the business that are not in groundedFacts.',
        'Describe observations politely as things you noticed, not as failures.',
        'Mention at most two observations and one clear, low-pressure call to action.',
        `Keep the message under ${input.maxWords} words.`,
        input.channel === 'email' ? 'Include a short subject line and a one-line opt-out ("If this is not relevant, just let me know and I will not follow up.").' : 'Keep it short and conversational for this channel.',
        'Do not imply a prior relationship, urgency or guaranteed results.',
        'Present the draft to the user for review. It must not be sent automatically.',
        'Save it with save_outreach_draft, passing the findingIds you used as grounded_finding_ids.',
      ],
      draft: null,
    };
  }

  async saveDraft(
    userId: string,
    input: { prospectId: string; channel: OutreachDraft['channel']; subject?: string; body: string; groundedFindingIds: string[] },
  ): Promise<OutreachDraft> {
    const p = await this.prospects.get(userId, input.prospectId);
    const known = new Set(p.findings.map((f) => f.id));
    const unknown = input.groundedFindingIds.filter((id) => !known.has(id));
    if (unknown.length) throw Errors.validation('Some grounded_finding_ids do not belong to this prospect', { unknown });
    const now = new Date().toISOString();
    return this.repo.createDraft({
      id: randomUUID(),
      userId,
      prospectId: p.id,
      channel: input.channel,
      body: input.body,
      groundedFindingIds: input.groundedFindingIds,
      status: 'draft_pending_user_review',
      createdAt: now,
      updatedAt: now,
      ...(input.subject ? { subject: input.subject } : {}),
    });
  }

  async recordEvent(
    userId: string,
    input: { prospectId: string; draftId?: string; type: OutreachEvent['type']; occurredAt?: string; note?: string },
  ): Promise<{ event: OutreachEvent; prospectStatus: Prospect['status'] }> {
    const p = await this.prospects.get(userId, input.prospectId);
    if (input.draftId) {
      const d = await this.repo.getDraft(userId, input.draftId);
      if (!d || d.prospectId !== p.id) throw Errors.notFound('Outreach draft');
    }
    const now = new Date().toISOString();
    const event = await this.repo.createEvent({
      id: randomUUID(),
      userId,
      prospectId: p.id,
      type: input.type,
      occurredAt: input.occurredAt ?? now,
      createdAt: now,
      ...(input.draftId ? { draftId: input.draftId } : {}),
      ...(input.note ? { note: input.note } : {}),
    });
    const nextStatus: Partial<Record<OutreachEvent['type'], Prospect['status']>> = {
      sent_manually: 'contacted',
      replied: 'replied',
      meeting_booked: 'replied',
      not_interested: 'lost',
    };
    const ns = nextStatus[input.type];
    if (ns && p.status !== 'won') await this.prospects.setStatus(p, ns);
    return { event, prospectStatus: ns && p.status !== 'won' ? ns : p.status };
  }

  listEvents(userId: string, prospectId: string) {
    return this.repo.listEvents(userId, prospectId);
  }
}
