import type {
  DailyActivity,
  Execution,
  ExecutionMetrics,
  ExecutionQuery,
  ExecutionRollup,
} from '@abayramli/backstage-plugin-template-pulse-common';

export function executionSuccessRate(completed: number, failed: number) {
  const finished = completed + failed;
  return finished ? (100 * completed) / finished : undefined;
}

type DailyCounts = Pick<DailyActivity, 'total' | 'completed' | 'failed'>;

export function buildDailyActivity(
  range: Pick<ExecutionQuery, 'from' | 'to'>,
  counts: ReadonlyMap<string, DailyCounts>,
): DailyActivity[] {
  const activity: DailyActivity[] = [];
  const end = Date.parse(range.to);
  for (let day = Date.parse(range.from); day < end; day += 86_400_000) {
    const date = new Date(day).toISOString().slice(0, 10);
    const { total, completed, failed } = counts.get(date) ?? {
      total: 0, completed: 0, failed: 0,
    };
    activity.push({ date, total, completed, failed, other: total - completed - failed });
  }
  return activity;
}

export function compareExecutionRollups(a: ExecutionRollup, b: ExecutionRollup) {
  return b.total - a.total || a.name.localeCompare(b.name);
}

export function executionRollupName(
  by: 'template' | 'user',
  id: string,
  templateName: string,
) {
  if (by === 'template') return templateName;
  return id === 'unknown' ? 'Unknown user' : id;
}

export function executionSearchTerms(search?: string) {
  return search?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
}

function summarize(rows: Execution[]): ExecutionMetrics {
  const completed = rows.filter(row => row.status === 'completed');
  const failed = rows.filter(row => row.status === 'failed').length;
  const durations = completed
    .map(row => row.durationMs)
    .filter(
      (value): value is number => value !== undefined && Number.isFinite(value),
    )
    .sort((a, b) => a - b);
  return {
    total: rows.length,
    completed: completed.length,
    failed,
    cancelled: rows.filter(row => row.status === 'cancelled').length,
    active: rows.filter(row => ['open', 'processing'].includes(row.status))
      .length,
    users: new Set(rows.map(row => row.userRef).filter(Boolean)).size,
    templates: new Set(
      rows.map(row => row.templateRef).filter(ref => ref !== 'unknown'),
    ).size,
    successRate: executionSuccessRate(completed.length, failed),
    averageMs: durations.length
      ? durations.reduce((sum, value) => sum + value, 0) / durations.length
      : undefined,
    // Nearest-rank percentile; the UI shows the sample count alongside it.
    p95Ms: durations.length
      ? durations[Math.ceil(durations.length * 0.95) - 1]
      : undefined,
    timedCompleted: durations.length,
  };
}

/** Compute health, adoption and detail pagination from authorized executions. @public */
export function aggregateExecutions(
  rows: Execution[],
  query: ExecutionQuery,
  limit: number,
) {
  function group(by: 'template' | 'user'): ExecutionRollup[] {
    const groups = new Map<string, Execution[]>();
    for (const row of rows) {
      const key =
        by === 'template' ? row.templateRef : row.userRef ?? 'unknown';
      const groupRuns = groups.get(key) ?? [];
      groupRuns.push(row);
      groups.set(key, groupRuns);
    }
    return [...groups.entries()]
      .map(([id, groupRuns]) => {
        return {
          id,
          name: executionRollupName(by, id, groupRuns[0].templateName),
          lastRun: groupRuns.reduce(
            (last, row) => (row.createdAt > last ? row.createdAt : last),
            '',
          ),
          ...summarize(groupRuns),
        };
      })
      .sort(compareExecutionRollups);
  }

  const counts = new Map<string, DailyCounts>();
  for (const row of rows) {
    const createdAt = new Date(row.createdAt);
    if (!Number.isFinite(createdAt.getTime())) continue;
    const date = createdAt.toISOString().slice(0, 10);
    const day = counts.get(date) ?? { total: 0, completed: 0, failed: 0 };
    day.total += 1;
    if (row.status === 'completed') day.completed += 1;
    else if (row.status === 'failed') day.failed += 1;
    counts.set(date, day);
  }
  return {
    ...paginateExecutions(filterExecutions(rows, query), query, limit),
    summary: summarize(rows),
    templates: group('template'),
    users: group('user'),
    activity: buildDailyActivity(query, counts),
  };
}

/** Match run-list filters against public execution metadata. @public */
export function filterExecutions(rows: Execution[], query: ExecutionQuery) {
  const terms = executionSearchTerms(query.query);
  return rows.filter(
    row =>
      (!query.status || row.status === query.status) &&
      terms.every(term =>
        [row.id, row.templateRef, row.templateName, row.userRef ?? ''].some(
          value => value.toLowerCase().includes(term),
        ),
      ),
  );
}

/** Sort and page an already filtered run list. @public */
export function paginateExecutions(
  matching: Execution[],
  query: ExecutionQuery,
  limit: number,
) {
  const field = query.sortBy ?? 'createdAt';
  const direction = query.sortDirection === 'ascending' ? 1 : -1;
  const ordered = [...matching].sort((a, b) => {
    const left = a[field];
    const right = b[field];
    if (left === undefined)
      return right === undefined ? b.id.localeCompare(a.id) : 1;
    if (right === undefined) return -1;
    const comparison =
      typeof left === 'number' && typeof right === 'number'
        ? left - right
        : String(left).toLowerCase().localeCompare(String(right).toLowerCase());
    return comparison * direction || b.id.localeCompare(a.id);
  });
  const offset = query.offset ?? 0;
  return {
    items: ordered.slice(offset, offset + limit),
    page: {
      offset,
      limit,
      total: matching.length,
      hasMore: offset + limit < matching.length,
    },
  };
}
