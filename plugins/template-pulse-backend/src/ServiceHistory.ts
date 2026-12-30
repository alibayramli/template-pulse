import type {
  BackstageCredentials,
  BackstageUserPrincipal,
  CacheService,
  LoggerService,
} from '@backstage/backend-plugin-api';
import { InputError, NotAllowedError } from '@backstage/errors';
import type {
  Execution,
  ExecutionAnalytics,
  ExecutionQuery,
} from '@abayramli/backstage-plugin-template-pulse-common';
import {
  aggregateExecutions,
  filterExecutions,
  paginateExecutions,
  type ExecutionHistory,
  type TeamMembersClient,
} from '@abayramli/backstage-plugin-template-pulse-node';
import type { ScaffolderTasksClient } from './ScaffolderTasksClient';
import { withAbort } from './withAbort';

type Task = Awaited<
  ReturnType<ScaffolderTasksClient['listTasks']>
>['items'][number];
type ServiceHistoryOptions = {
  scaffolder: Pick<ScaffolderTasksClient, 'listTasks' | 'getLogs'>;
  teams: Pick<TeamMembersClient, 'getMembers'>;
  cache: Pick<CacheService, 'get' | 'set'>;
  logger: Pick<LoggerService, 'debug'>;
};

function ownerRef(task: Task): string | undefined {
  // The HTTP task record also carries createdBy. Prefer it over the decorated
  // catalog identity; older Scaffolder service typings only declare spec.user.
  return (
    (task as Task & { createdBy?: string }).createdBy ?? task.spec.user?.ref
  );
}

async function mapLimited<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>,
  signal: AbortSignal,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, items.length) }, async () => {
      while (next < items.length) {
        signal.throwIfAborted();
        const index = next++;
        results[index] = await fn(items[index]);
      }
    }),
  );
  return results;
}

function newestFirst(a: Execution, b: Execution) {
  return Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id);
}

function taskMetadata(task: Task): Execution {
  return {
    id: task.id,
    templateRef: task.spec.templateInfo?.entityRef ?? 'unknown',
    templateName:
      task.spec.templateInfo?.entity?.metadata.title ??
      task.spec.templateInfo?.entity?.metadata.name ??
      task.spec.templateInfo?.entityRef ??
      'Unknown template',
    userRef: ownerRef(task),
    status: task.status,
    createdAt: task.createdAt,
  };
}

async function readTiming(
  task: Task,
  key: string,
  credentials: BackstageCredentials,
  { scaffolder, cache, logger }: ServiceHistoryOptions,
  signal: AbortSignal,
  timingBudget: { remainingRequests: number; remainingBytes: number },
): Promise<number | undefined> {
  signal.throwIfAborted();
  try {
    const cached = await withAbort(
      cache.get<{ durationMs: number | null }>(key),
      signal,
    );
    if (cached) return cached.durationMs ?? undefined;
  } catch {
    signal.throwIfAborted();
    logger.debug(`Execution timing cache read failed for task ${task.id}`);
  }
  if (timingBudget.remainingRequests <= 0 || timingBudget.remainingBytes <= 0)
    return undefined;
  timingBudget.remainingRequests--;

  let durationMs: number | null = null;
  try {
    const events = await withAbort(
      scaffolder.getLogs(
        { taskId: task.id },
        {
          credentials,
          signal,
          onBytes: size => {
            timingBudget.remainingBytes -= size;
            if (timingBudget.remainingBytes < 0)
              throw new Error('Analytics timing response budget exceeded');
          },
        },
      ),
      signal,
    );
    const start = Date.parse(task.createdAt);
    for (const event of events) {
      if (event.type !== 'completion' && event.type !== 'cancelled') continue;
      if (event.body.status && event.body.status !== task.status) continue;
      const elapsed = Date.parse(event.createdAt) - start;
      if (elapsed >= 0) durationMs = Math.max(durationMs ?? 0, elapsed);
    }
  } catch {
    signal.throwIfAborted();
    logger.debug(`Execution timing unavailable for task ${task.id}`);
    return undefined;
  }

  // A completion event may arrive after the task changes status.
  const ttl = durationMs === null ? 60_000 : 3_600_000;
  try {
    await withAbort(cache.set(key, { durationMs }, { ttl }), signal);
  } catch {
    signal.throwIfAborted();
    logger.debug(`Execution timing cache write failed for task ${task.id}`);
  }
  return durationMs ?? undefined;
}

export class ServiceHistory implements ExecutionHistory {
  private readonly pendingTimings = new Map<string, Promise<number | undefined>>();

  constructor(private readonly options: ServiceHistoryOptions) {}

  async search(
    query: ExecutionQuery,
    credentials: BackstageCredentials,
    maxTasks: number,
    signal = AbortSignal.timeout(30_000),
  ): Promise<ExecutionAnalytics> {
    const { filteredRuns, metadata, sourceTotal, more, addTimings } =
      await this.readTasks(query, credentials, maxTasks, signal);
    // Resolve summary timings before detail-only runs can spend the budget.
    const completed = filteredRuns.filter(row => row.status === 'completed');
    const others = filteredRuns.filter(row => row.status !== 'completed');
    const timedCompleted = await addTimings(completed);
    const visible = query.status || query.query
      ? new Set(filterExecutions(others, query))
      : undefined;
    const rows = timedCompleted.concat(await addTimings(others, visible));
    const analytics = aggregateExecutions(rows.sort(newestFirst), query, maxTasks);
    // Prefer the table's label, then fill in templates outside the current filters.
    const templates = new Map(analytics.templates.map(({ id, name }) => [id, name]));
    for (const row of metadata.sort(newestFirst)) {
      if (!templates.has(row.templateRef)) templates.set(row.templateRef, row.templateName);
    }
    const result: ExecutionAnalytics = {
      scope: query.scope,
      ...analytics,
      facets: {
        templates: [...templates]
          .map(([id, name]) => ({ id, name }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        users: [
          ...new Set(
            metadata
              .map(row => row.userRef)
              .filter((ref): ref is string => Boolean(ref)),
          ),
        ].sort(),
      },
      window: {
        historySource: 'service',
        limit: maxTasks,
        scanned: metadata.length,
        sourceTotal,
        truncated: more,
        oldestAt: metadata.at(-1)?.createdAt,
        generatedAt: new Date().toISOString(),
      },
    };
    signal.throwIfAborted();
    return result;
  }

  async searchExecutions(
    query: ExecutionQuery,
    credentials: BackstageCredentials,
    maxTasks: number,
    signal = AbortSignal.timeout(30_000),
  ) {
    const { filteredRuns, addTimings } = await this.readTasks(
      query, credentials, maxTasks, signal,
    );
    const rows = await addTimings(filterExecutions(filteredRuns, query));
    signal.throwIfAborted();
    return paginateExecutions(rows, query, maxTasks);
  }

  private async readTasks(
    query: ExecutionQuery,
    credentials: BackstageCredentials,
    maxTasks: number,
    signal: AbortSignal,
  ) {
    if (query.allTime || query.offset || query.cursor) {
      throw new InputError(
        'All-history search and result pagination require the database history source.',
      );
    }
    const principal = credentials.principal as Partial<BackstageUserPrincipal> | undefined;
    if (principal?.type !== 'user' || typeof principal.userEntityRef !== 'string')
      throw new NotAllowedError('Execution analytics require user credentials');
    const callerRef = principal.userEntityRef;
    const { scope } = query;
    const teamMembers = query.teamRef
      ? new Set(
          await withAbort(
            this.options.teams.getMembers(query.teamRef, credentials, signal),
            signal,
          ),
        )
      : undefined;

    // Page the public service rather than relying on private Scaffolder tables.
    // Its task policy continues to apply, including administrator restrictions.
    const tasks = new Map<string, Task>();
    let sourceTotal: number | undefined;
    let offset = 0;
    let more = false;
    while (offset < maxTasks) {
      signal.throwIfAborted();
      const limit = Math.min(100, maxTasks - offset);
      const page = await withAbort(
        this.options.scaffolder.listTasks(
          {
            createdBy: scope === 'mine' ? callerRef : query.userRef,
            limit,
            offset,
          },
          { credentials, signal },
        ),
        signal,
      );
      sourceTotal = page.totalItems;
      for (const task of page.items) {
        if (
          (scope === 'all' || ownerRef(task) === callerRef) &&
          (!teamMembers || teamMembers.has(ownerRef(task) ?? ''))
        )
          tasks.set(task.id, task);
      }
      offset += page.items.length;
      more =
        sourceTotal === undefined
          ? page.items.length === limit
          : offset < sourceTotal;
      if (!page.items.length || !more) break;
    }

    const metadata = [...tasks.values()].map(taskMetadata);
    const from = Date.parse(query.from);
    const to = Date.parse(query.to);
    // Apply dashboard filters before fetching timings. Search and status only affect the run list.
    // The public Scaffolder service does not support these filters itself.
    const filteredRuns = metadata.filter(row => {
      const date = Date.parse(row.createdAt);
      return (
        date >= from &&
        date < to &&
        (!query.templateRef || row.templateRef === query.templateRef) &&
        (!query.userRef || row.userRef === query.userRef)
      );
    });
    // Scaffolder exposes events per task. Only cache misses that start a request count.
    const timingBudget = { remainingRequests: 20, remainingBytes: 16 * 1024 * 1024 };
    const timingFor = async (task: Task): Promise<number | undefined> => {
      // Share only the duration after each caller's task listing has been authorized.
      const key = JSON.stringify([
        callerRef, task.id, task.createdAt, task.status, task.lastHeartbeatAt,
      ]);
      const pending = this.pendingTimings.get(key);
      if (pending) {
        try {
          return await withAbort(pending, signal);
        } catch {
          // The request that started the lookup may have disconnected.
          signal.throwIfAborted();
          return timingFor(task);
        }
      }
      const lookup = readTiming(task, key, credentials, this.options, signal, timingBudget);
      this.pendingTimings.set(key, lookup);
      try {
        return await lookup;
      } finally {
        this.pendingTimings.delete(key);
      }
    };
    const addTimings = (rows: Execution[], visible?: Set<Execution>) =>
      mapLimited(
        rows,
        async row => {
          if (!['completed', 'failed', 'cancelled'].includes(row.status)) return row;
          if (visible && !visible.has(row)) return row;
          const durationMs = await timingFor(tasks.get(row.id)!);
          return durationMs === undefined ? row : { ...row, durationMs };
        },
        signal,
      );
    return { filteredRuns, metadata, sourceTotal, more, addTimings };
  }
}
