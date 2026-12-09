import type { Logger } from './logger.js';

/**
 * Background job contract. The in-process implementation runs jobs on the
 * event loop after the request returns. A BullMQ/Redis implementation with the
 * same interface replaces it in the background-workers phase, so jobs survive
 * restarts and can run on separate worker processes.
 */
export interface JobQueue {
  enqueue(name: string, run: () => Promise<void>): Promise<void>;
  /** Resolves when all queued jobs have finished (tests and graceful shutdown). */
  drain(): Promise<void>;
}

export class InProcessJobQueue implements JobQueue {
  private readonly pending = new Set<Promise<void>>();
  constructor(private readonly logger: Logger) {}

  async enqueue(name: string, run: () => Promise<void>) {
    const p = new Promise<void>((resolve) => setImmediate(resolve))
      .then(run)
      .catch((err) => this.logger.error({ err, job: name }, 'background job failed'))
      .finally(() => this.pending.delete(p));
    this.pending.add(p);
  }

  async drain() {
    while (this.pending.size) await Promise.all([...this.pending]);
  }
}
