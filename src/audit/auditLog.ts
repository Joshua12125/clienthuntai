import { randomUUID } from 'node:crypto';
import type { Logger } from '../lib/logger.js';

export interface AuditEntry {
  id: string;
  at: Date;
  userId: string | null;
  action: string;
  outcome: 'success' | 'denied' | 'error';
  errorCode?: string;
  /** Small, non-sensitive metadata only. Never tokens, message bodies or contact values. */
  meta?: Record<string, string | number | boolean | null>;
}

export interface AuditLog {
  record(entry: Omit<AuditEntry, 'id' | 'at'>): Promise<void>;
}

export class MemoryAuditLog implements AuditLog {
  readonly entries: AuditEntry[] = [];
  constructor(private readonly logger?: Logger) {}
  async record(entry: Omit<AuditEntry, 'id' | 'at'>) {
    const full = { ...entry, id: randomUUID(), at: new Date() };
    this.entries.push(full);
    if (this.entries.length > 50_000) this.entries.splice(0, 10_000);
    this.logger?.info({ audit: full }, 'audit');
  }
}
