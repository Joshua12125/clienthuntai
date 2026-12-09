import type { OpportunitySearch, OutreachDraft, OutreachEvent, Prospect, ProspectStatus } from '../domain/types.js';

/**
 * Repository contracts. Every method is scoped by userId: there is no method
 * that can read another user's rows. The Postgres implementation (Phase 3)
 * adds Row Level Security as a second, database-level guarantee.
 */
export interface ProspectRepository {
  create(p: Prospect): Promise<Prospect>;
  update(p: Prospect): Promise<Prospect>;
  get(userId: string, id: string): Promise<Prospect | undefined>;
  findByDomainKey(userId: string, domainKey: string): Promise<Prospect | undefined>;
  findByNameAndLocation(userId: string, name: string, location: string | undefined): Promise<Prospect | undefined>;
  count(userId: string): Promise<number>;
  delete(userId: string, id: string): Promise<boolean>;
  list(
    userId: string,
    filter: { status?: ProspectStatus; tag?: string; minScore?: number; ids?: string[] },
    page: { limit: number; offset: number },
  ): Promise<{ items: Prospect[]; total: number }>;
}

export interface SearchRepository {
  create(s: OpportunitySearch): Promise<OpportunitySearch>;
  update(s: OpportunitySearch): Promise<OpportunitySearch>;
  get(userId: string, id: string): Promise<OpportunitySearch | undefined>;
}

export interface OutreachRepository {
  createDraft(d: OutreachDraft): Promise<OutreachDraft>;
  getDraft(userId: string, id: string): Promise<OutreachDraft | undefined>;
  createEvent(e: OutreachEvent): Promise<OutreachEvent>;
  listEvents(userId: string, prospectId: string): Promise<OutreachEvent[]>;
  deleteForProspect(userId: string, prospectId: string): Promise<{ drafts: number; events: number }>;
}

const clone = <T>(v: T): T => structuredClone(v);

export class MemoryProspectRepository implements ProspectRepository {
  private readonly rows = new Map<string, Prospect>();
  async create(p: Prospect) {
    this.rows.set(p.id, clone(p));
    return clone(p);
  }
  async update(p: Prospect) {
    const existing = this.rows.get(p.id);
    if (!existing || existing.userId !== p.userId) throw new Error('prospect not found for update');
    this.rows.set(p.id, clone(p));
    return clone(p);
  }
  async get(userId: string, id: string) {
    const p = this.rows.get(id);
    return p && p.userId === userId ? clone(p) : undefined;
  }
  private mine(userId: string) {
    return [...this.rows.values()].filter((p) => p.userId === userId);
  }
  async findByDomainKey(userId: string, domainKey: string) {
    const p = this.mine(userId).find((x) => x.domainKey === domainKey);
    return p ? clone(p) : undefined;
  }
  async findByNameAndLocation(userId: string, name: string, location: string | undefined) {
    const n = name.trim().toLowerCase();
    const l = (location ?? '').trim().toLowerCase();
    const p = this.mine(userId).find(
      (x) => x.businessName.trim().toLowerCase() === n && (x.location ?? '').trim().toLowerCase() === l,
    );
    return p ? clone(p) : undefined;
  }
  async count(userId: string) {
    return this.mine(userId).length;
  }
  async delete(userId: string, id: string) {
    const p = this.rows.get(id);
    if (!p || p.userId !== userId) return false;
    return this.rows.delete(id);
  }
  async list(
    userId: string,
    filter: { status?: ProspectStatus; tag?: string; minScore?: number; ids?: string[] },
    page: { limit: number; offset: number },
  ) {
    const all = this.mine(userId)
      .filter((p) => !filter.status || p.status === filter.status)
      .filter((p) => !filter.tag || p.tags.includes(filter.tag))
      .filter((p) => filter.minScore === undefined || (p.score?.value ?? -1) >= filter.minScore)
      .filter((p) => !filter.ids || filter.ids.includes(p.id))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { items: all.slice(page.offset, page.offset + page.limit).map(clone), total: all.length };
  }
}

export class MemorySearchRepository implements SearchRepository {
  private readonly rows = new Map<string, OpportunitySearch>();
  async create(s: OpportunitySearch) {
    this.rows.set(s.id, clone(s));
    return clone(s);
  }
  async update(s: OpportunitySearch) {
    this.rows.set(s.id, clone(s));
    return clone(s);
  }
  async get(userId: string, id: string) {
    const s = this.rows.get(id);
    return s && s.userId === userId ? clone(s) : undefined;
  }
}

export class MemoryOutreachRepository implements OutreachRepository {
  private readonly drafts = new Map<string, OutreachDraft>();
  private events: OutreachEvent[] = [];
  async createDraft(d: OutreachDraft) {
    this.drafts.set(d.id, clone(d));
    return clone(d);
  }
  async getDraft(userId: string, id: string) {
    const d = this.drafts.get(id);
    return d && d.userId === userId ? clone(d) : undefined;
  }
  async createEvent(e: OutreachEvent) {
    this.events.push(clone(e));
    return clone(e);
  }
  async listEvents(userId: string, prospectId: string) {
    return this.events.filter((e) => e.userId === userId && e.prospectId === prospectId).map(clone);
  }
  async deleteForProspect(userId: string, prospectId: string) {
    let drafts = 0;
    for (const [id, d] of this.drafts) {
      if (d.userId === userId && d.prospectId === prospectId) {
        this.drafts.delete(id);
        drafts++;
      }
    }
    const before = this.events.length;
    this.events = this.events.filter((e) => !(e.userId === userId && e.prospectId === prospectId));
    return { drafts, events: before - this.events.length };
  }
}
