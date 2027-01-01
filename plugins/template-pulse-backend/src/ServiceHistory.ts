import type {
  BackstageCredentials,
  BackstageUserPrincipal,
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
import type { ListedTask } from './ScaffolderTasksClient';
import { TaskTimings, type TaskServices } from './TaskTimings';
import { withAbort } from './withAbort';

type ServiceHistoryOptions = TaskServices & {
  teams: Pick<TeamMembersClient, 'getMembers'>;
};

function newestFirst(a: Execution, b: Execution) {
  return Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id);
}

function taskMetadata(task: ListedTask, userRef?: string): Execution {
  const template = task.spec.templateInfo;
  return {
    id: task.id,
    templateRef: template?.entityRef ?? 'unknown',
    templateName:
      template?.entity?.metadata.title ??
      template?.entity?.metadata.name ??
      template?.entityRef ??
      'Unknown template',
    userRef,
    status: task.status,
    createdAt: task.createdAt,
  };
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
    const { filteredRuns, metadata, sourceTotal, more, timings } =
      await this.readTasks(query, credentials, maxTasks, signal);
    // Resolve summary timings before detail-only runs can spend the budget.
    const completed = filteredRuns.filter(row => row.status === 'completed');
    const others = filteredRuns.filter(row => row.status !== 'completed');
    await timings.add(completed);
    await timings.add(filterExecutions(others, query));
    const analytics = aggregateExecutions(
      filteredRuns.sort(newestFirst),
      query,
      maxTasks,
    );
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
    const { filteredRuns, timings } = await this.readTasks(
      query, credentials, maxTasks, signal,
    );
    const rows = filterExecutions(filteredRuns, query);
    await timings.add(rows);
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
    const tasks = new Map<string, { row: Execution; lastHeartbeatAt?: string }>();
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
        const userRef = task.createdBy ?? task.spec.user?.ref;
        if (scope === 'mine' && userRef !== callerRef) continue;
        if (teamMembers && !teamMembers.has(userRef ?? '')) continue;
        tasks.set(task.id, {
          row: taskMetadata(task, userRef),
          lastHeartbeatAt: task.lastHeartbeatAt,
        });
      }
      offset += page.items.length;
      more =
        sourceTotal === undefined
          ? page.items.length === limit
          : offset < sourceTotal;
      if (!page.items.length || !more) break;
    }

    const metadata = [...tasks.values()].map(task => task.row);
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
    const timings = new TaskTimings(this.options, {
      credentials,
      signal,
      pending: this.pendingTimings,
      cacheKey: row =>
        JSON.stringify([
          callerRef,
          row.id,
          row.createdAt,
          row.status,
          tasks.get(row.id)?.lastHeartbeatAt,
        ]),
    });
    return { filteredRuns, metadata, sourceTotal, more, timings };
  }
}
