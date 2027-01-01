import type {
  BackstageCredentials,
  CacheService,
  LoggerService,
} from '@backstage/backend-plugin-api';
import type { Execution } from '@abayramli/backstage-plugin-template-pulse-common';
import type { ScaffolderTasksClient } from './ScaffolderTasksClient';
import { withAbort } from './withAbort';

export type TaskServices = {
  scaffolder: Pick<ScaffolderTasksClient, 'listTasks' | 'getLogs'>;
  cache: Pick<CacheService, 'get' | 'set'>;
  logger: Pick<LoggerService, 'debug'>;
};

type TimingRequest = {
  credentials: BackstageCredentials;
  signal: AbortSignal;
  cacheKey: (row: Execution) => string;
  pending: Map<string, Promise<number | undefined>>;
};

export class TaskTimings {
  private remainingRequests = 20;
  private remainingBytes = 16 * 1024 * 1024;

  constructor(
    private readonly services: TaskServices,
    private readonly request: TimingRequest,
  ) {}

  // Enrich the request's own rows in place. Only cache misses spend the budget.
  async add(rows: Execution[]) {
    const queue = rows.values();
    const worker = async () => {
      for (const row of queue) {
        this.request.signal.throwIfAborted();
        if (!['completed', 'failed', 'cancelled'].includes(row.status)) continue;
        const durationMs = await this.lookup(row);
        if (durationMs !== undefined) row.durationMs = durationMs;
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, rows.length) }, worker));
  }

  private async lookup(row: Execution): Promise<number | undefined> {
    const { cacheKey, pending, signal } = this.request;
    const key = cacheKey(row);
    const existing = pending.get(key);
    if (existing) {
      try {
        return await withAbort(existing, signal);
      } catch {
        // The request that started the lookup may have disconnected.
        signal.throwIfAborted();
        return this.lookup(row);
      }
    }
    const lookup = this.readTiming(row, key);
    pending.set(key, lookup);
    try {
      return await lookup;
    } finally {
      pending.delete(key);
    }
  }

  private async readTiming(row: Execution, key: string): Promise<number | undefined> {
    const { scaffolder, cache, logger } = this.services;
    const { credentials, signal } = this.request;
    signal.throwIfAborted();
    try {
      const cached = await withAbort(
        cache.get<{ durationMs: number | null }>(key),
        signal,
      );
      if (cached) return cached.durationMs ?? undefined;
    } catch {
      signal.throwIfAborted();
      logger.debug(`Execution timing cache read failed for task ${row.id}`);
    }
    if (this.remainingRequests <= 0 || this.remainingBytes <= 0)
      return undefined;
    this.remainingRequests--;

    let durationMs: number | null = null;
    try {
      const events = await withAbort(
        scaffolder.getLogs(
          { taskId: row.id },
          {
            credentials,
            signal,
            onBytes: size => {
              this.remainingBytes -= size;
              if (this.remainingBytes < 0)
                throw new Error('Analytics timing response budget exceeded');
            },
          },
        ),
        signal,
      );
      const start = Date.parse(row.createdAt);
      for (const event of events) {
        if (event.type !== 'completion' && event.type !== 'cancelled') continue;
        if (event.body.status && event.body.status !== row.status) continue;
        const elapsed = Date.parse(event.createdAt) - start;
        if (elapsed >= 0) durationMs = Math.max(durationMs ?? 0, elapsed);
      }
    } catch {
      signal.throwIfAborted();
      logger.debug(`Execution timing unavailable for task ${row.id}`);
      return undefined;
    }

    // A completion event may arrive after the task changes status.
    const ttl = durationMs === null ? 60_000 : 3_600_000;
    try {
      await withAbort(cache.set(key, { durationMs }, { ttl }), signal);
    } catch {
      signal.throwIfAborted();
      logger.debug(`Execution timing cache write failed for task ${row.id}`);
    }
    return durationMs ?? undefined;
  }
}
