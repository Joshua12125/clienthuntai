import type { Prospect, ServiceCategory } from '../domain/types.js';

/**
 * Transparent, deterministic opportunity score (0-100) computed only from
 * evidence stored on the prospect. Every point awarded is explained and linked
 * to the finding or contact that earned it. No model calls, no guessing.
 *
 *   Opportunity evidence   up to 40  (pain points / opportunities, weighted by confidence)
 *   Service fit            up to 30  (evidence in categories the freelancer sells)
 *   Reachability           up to 20  (public business contact routes)
 *   Research coverage      up to 10  (independent source pages)
 */
export interface ScoreBreakdownItem {
  component: 'opportunity_evidence' | 'service_fit' | 'reachability' | 'research_coverage';
  points: number;
  max: number;
  reasons: { text: string; findingId?: string; contactId?: string; sourceUrl?: string }[];
}

export interface ScoreResult {
  prospectId: string;
  score: number;
  grade: 'A' | 'B' | 'C' | 'D';
  insufficientEvidence: boolean;
  breakdown: ScoreBreakdownItem[];
  missingEvidence: string[];
}

const CONF_WEIGHT = { high: 8, medium: 5, low: 2 } as const;

export function scoreProspect(p: Prospect, services: ServiceCategory[]): ScoreResult {
  const issues = p.findings.filter((f) => f.kind === 'pain_point' || f.kind === 'opportunity');

  const evidence: ScoreBreakdownItem = { component: 'opportunity_evidence', points: 0, max: 40, reasons: [] };
  for (const f of issues) {
    evidence.points += CONF_WEIGHT[f.confidence];
    evidence.reasons.push({ text: `${f.summary} (${f.confidence} confidence)`, findingId: f.id, sourceUrl: f.sourceUrl });
  }
  evidence.points = Math.min(40, evidence.points);

  const fit: ScoreBreakdownItem = { component: 'service_fit', points: 0, max: 30, reasons: [] };
  const fitting = issues.filter((f) => services.includes(f.category));
  const fitCategories = new Set(fitting.map((f) => f.category));
  fit.points = Math.min(30, fitCategories.size * 10 + Math.max(0, fitting.length - fitCategories.size) * 3);
  for (const f of fitting) fit.reasons.push({ text: `Matches your ${f.category.replace(/_/g, ' ')} service`, findingId: f.id, sourceUrl: f.sourceUrl });

  const reach: ScoreBreakdownItem = { component: 'reachability', points: 0, max: 20, reasons: [] };
  const roleEmail = p.contacts.find((c) => c.type === 'email' && c.mailboxKind === 'role' && c.verification?.status !== 'no_mail_server' && c.verification?.status !== 'syntax_invalid');
  const anyEmail = roleEmail ?? p.contacts.find((c) => c.type === 'email' && c.verification?.status !== 'no_mail_server' && c.verification?.status !== 'syntax_invalid');
  if (anyEmail) {
    const pts = anyEmail.mailboxKind === 'role' ? 10 : 7;
    const verified = anyEmail.verification?.status === 'mail_server_found' || anyEmail.verification?.status === 'deliverable';
    reach.points += pts + (verified ? 3 : 0);
    reach.reasons.push({ text: `Public business email${verified ? ' (domain accepts mail)' : ''}`, contactId: anyEmail.id, sourceUrl: anyEmail.sourceUrl });
  }
  const form = p.contacts.find((c) => c.type === 'contact_form');
  if (form) {
    reach.points += 4;
    reach.reasons.push({ text: 'Contact form available', contactId: form.id, sourceUrl: form.sourceUrl });
  }
  const phone = p.contacts.find((c) => c.type === 'phone');
  if (phone) {
    reach.points += 3;
    reach.reasons.push({ text: 'Public phone number', contactId: phone.id, sourceUrl: phone.sourceUrl });
  }
  reach.points = Math.min(20, reach.points);

  const coverage: ScoreBreakdownItem = { component: 'research_coverage', points: 0, max: 10, reasons: [] };
  const pagesSeen = new Set([...p.findings.map((f) => f.sourceUrl), ...p.contacts.map((c) => c.sourceUrl)]);
  coverage.points = Math.min(10, pagesSeen.size * 4);
  if (pagesSeen.size) coverage.reasons.push({ text: `${pagesSeen.size} source page(s) analysed` });

  const missingEvidence: string[] = [];
  if (issues.length === 0) missingEvidence.push('No pain points recorded: run analyze_business_pain_points with this prospect_id');
  if (p.contacts.length === 0) missingEvidence.push('No contacts recorded: run find_business_contacts with this prospect_id');
  if (services.length === 0) missingEvidence.push('No freelancer services given, so service fit could not be scored');

  const breakdown = [evidence, fit, reach, coverage];
  const score = breakdown.reduce((s, b) => s + b.points, 0);
  const grade = score >= 75 ? 'A' : score >= 55 ? 'B' : score >= 35 ? 'C' : 'D';
  return { prospectId: p.id, score, grade, insufficientEvidence: issues.length < 2, breakdown, missingEvidence };
}
