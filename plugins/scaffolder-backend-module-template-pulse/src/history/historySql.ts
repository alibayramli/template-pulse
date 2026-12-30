import type { Knex } from 'knex';
import type {
  DailyActivity,
  ExecutionFacet,
  ExecutionMetrics,
  ExecutionQuery,
} from '@abayramli/backstage-plugin-template-pulse-common';
import {
  buildDailyActivity,
  compareExecutionRollups,
  executionRollupName,
  executionSearchTerms,
  executionSuccessRate,
} from '@abayramli/backstage-plugin-template-pulse-node';
import { applyDateRange } from './historySources';
import type { RunHistoryQuery } from './historyWorkload';

export function isoDate(value: Date | string) {
  if (value instanceof Date) return value.toISOString();
  return new Date(
    value.includes('T') ? value : `${value.replace(' ', 'T')}Z`,
  ).toISOString();
}

/** Order public metadata before LIMIT/OFFSET, with missing values last in either direction. */
export function orderExecutionDetails<T extends Knex.QueryBuilder>(
  query: T,
  sort: Pick<ExecutionQuery, 'sortBy' | 'sortDirection'>,
) {
  const column = {
    templateName: 'template_name',
    userRef: 'user_ref',
    status: 'status',
    createdAt: 'created_at',
    durationMs: 'duration_ms',
  }[sort.sortBy ?? 'createdAt'];
  const direction = sort.sortDirection === 'ascending' ? 'asc' : 'desc';
  if (column === 'duration_ms' || column === 'user_ref')
    query.orderByRaw('?? IS NULL ASC', [column]);
  if (['template_name', 'user_ref', 'status'].includes(column))
    query.orderByRaw(`LOWER(??) ${direction}`, [column]);
  else query.orderBy(column, direction);
  query.orderBy('id', 'desc');
  return query;
}

/** Project only execution metadata and timing; task specs and event bodies stay in SQL. */
export function executionProjection(
  db: Knex,
  filteredRuns: Knex.QueryBuilder,
  postgres: boolean,
  purpose: 'details' | 'metrics' = 'details',
) {
  const eventStatus = postgres
    ? "(e.body::jsonb #>> '{status}')"
    : "json_extract(e.body, '$.status')";
  const finishedAt = db('task_events as e')
    .max('e.created_at')
    .whereRaw('?? = ??', ['e.task_id', 't.id'])
    .whereRaw('?? >= ??', ['e.created_at', 't.created_at'])
    .whereIn('e.event_type', ['completion', 'cancelled'])
    .whereRaw(`COALESCE(${eventStatus}, t.status) = t.status`);
  const metadata = filteredRuns.clone().select(finishedAt.as('finished_at'));
  // Only successful runs contribute timings to the summary and rollups.
  const timed = purpose === 'metrics'
    ? "status = 'completed'"
    : "status IN ('completed', 'failed', 'cancelled')";
  const elapsed = postgres
    ? 'EXTRACT(EPOCH FROM (finished_at - created_at)) * 1000'
    : 'ROUND((julianday(finished_at) - julianday(created_at)) * 86400000)';
  return db
    .from(metadata.as('metadata'))
    .select(
      'id',
      'status',
      'created_at',
      'template_ref',
      'template_name',
      'user_ref',
    )
    .select(db.raw(`CASE WHEN ${timed} THEN ${elapsed} END AS duration_ms`));
}

export const FILTER_OPTION_LIMIT = 100;

function literalPattern(value: string) {
  return `%${value.toLowerCase().replace(/[!%_]/g, char => `!${char}`)}%`;
}

export type FilterSearch = {
  filter: ExecutionFacet;
  search?: string;
  userNames?: ReadonlyMap<string, string>;
};

export function filterOptionsQuery(
  db: Knex,
  source: Knex.QueryBuilder,
  { filter, search, userNames }: FilterSearch,
) {
  const choices = filter === 'template'
    ? db.from(db.from(source.clone().as('authorized')).select(
        'template_ref AS id',
        'template_name AS name',
        db.raw('ROW_NUMBER() OVER (PARTITION BY template_ref ORDER BY created_at DESC, id DESC) AS latest_rank'),
      ).as('ranked_choices')).select('id', 'name').where('latest_rank', 1)
    : db.from(source.clone().as('choices')).distinct('user_ref AS id', 'user_ref AS name').whereNotNull('user_ref').whereNot('user_ref', '');
  const result = db.from(choices.as('filter_options')).select('id', 'name');
  if (search) {
    const pattern = literalPattern(search);
    result.where(builder => {
      builder.whereRaw("LOWER(id) LIKE ? ESCAPE '!'", [pattern]);
      if (filter === 'template') {
        builder.orWhereRaw("LOWER(name) LIKE ? ESCAPE '!'", [pattern]);
        return;
      }
      if (userNames?.size) builder.orWhereIn('id', [...userNames.keys()]);
      if (/\s/.test(search))
        builder.orWhereRaw("LOWER(id) LIKE ? ESCAPE '!'", [
          literalPattern(search.replace(/\s+/g, '-')),
        ]);
    });
  }
  return result.orderByRaw('LOWER(name) ASC').orderBy('id').limit(FILTER_OPTION_LIMIT + 1);
}

/** Search is literal, parameterized and limited to the same public metadata as service history. */
export function filterExecutionDetails(
  query: Knex.QueryBuilder,
  filters: { status?: string; query?: string },
) {
  if (filters.status) query.where('status', filters.status);
  for (const term of executionSearchTerms(filters.query)) {
    const pattern = literalPattern(term);
    query.andWhere(builder => {
      for (const column of [
        'id',
        'template_ref',
        'template_name',
        'user_ref',
      ]) {
        // CAST also supports Scaffolder's PostgreSQL UUID task IDs.
        builder.orWhereRaw(
          "LOWER(COALESCE(CAST(?? AS TEXT), '')) LIKE ? ESCAPE '!'",
          [column, pattern],
        );
      }
    });
  }
  return query;
}

/** Compute complete metrics and nearest-rank P95 in the database, independent of detail pagination. */
function metricsQuery(
  db: Knex,
  executions: Knex.QueryBuilder,
  postgres: boolean,
  group?: 'template' | 'user',
) {
  const groupColumn =
    group === 'template' ? 'template_ref' : "COALESCE(user_ref, 'unknown')";
  const partition = group ? `PARTITION BY ${groupColumn}` : '';
  const ranked = db.from(executions.clone().as('executions')).select('*');
  if (!postgres) {
    ranked.select(
      db.raw(`ROW_NUMBER() OVER (${partition} ORDER BY duration_ms NULLS LAST) AS duration_rank`),
      db.raw(`COUNT(duration_ms) OVER (${partition}) AS timed_count`),
    );
  }
  if (group === 'template') {
    ranked.select(db.raw(
      `ROW_NUMBER() OVER (${partition} ORDER BY created_at DESC, id DESC) AS latest_rank`,
    ));
  }
  const p95 = postgres
    ? 'PERCENTILE_DISC(0.95) WITHIN GROUP (ORDER BY duration_ms)'
    : `MAX(CASE WHEN duration_rank = CAST((timed_count * 95 + 99) / 100 AS INTEGER)
      THEN duration_ms END)`;
  const result = db.from(ranked.as('ranked')).select(
    db.raw('COUNT(*) AS total'),
    db.raw(
      "SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed",
    ),
    db.raw("SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed"),
    db.raw(
      "SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled",
    ),
    db.raw(
      "SUM(CASE WHEN status IN ('open', 'processing') THEN 1 ELSE 0 END) AS active",
    ),
    db.raw("COUNT(DISTINCT NULLIF(user_ref, '')) AS users"),
    db.raw("COUNT(DISTINCT NULLIF(template_ref, 'unknown')) AS templates"),
    db.raw('COUNT(duration_ms) AS timed_completed'),
    db.raw('AVG(duration_ms) AS average_ms'),
    db.raw(`${p95} AS p95_ms`),
  );
  if (group) {
    result
      .select(
        db.raw(`${groupColumn} AS id`),
        db.raw('MAX(created_at) AS last_run'),
      )
      .select(db.raw(group === 'template'
        ? 'MAX(CASE WHEN latest_rank = 1 THEN template_name END) AS name'
        : 'NULL AS name'))
      .groupByRaw(groupColumn);
  }
  return result;
}

function mapMetrics(row: Record<string, unknown>): ExecutionMetrics {
  const count = (key: string) => Number(row[key] ?? 0);
  const completed = count('completed');
  const failed = count('failed');
  return {
    total: count('total'),
    completed,
    failed,
    cancelled: count('cancelled'),
    active: count('active'),
    users: count('users'),
    templates: count('templates'),
    timedCompleted: count('timed_completed'),
    successRate: executionSuccessRate(completed, failed),
    averageMs:
      row.average_ms === null || row.average_ms === undefined
        ? undefined
        : Number(row.average_ms),
    p95Ms:
      row.p95_ms === null || row.p95_ms === undefined
        ? undefined
        : Number(row.p95_ms),
  };
}

export async function readSummaryAndRollups(
  db: Knex,
  postgres: boolean,
  filteredRuns: Knex.QueryBuilder,
  maxHistoryRows: number,
  run: RunHistoryQuery,
) {
  // Materialize completion timings once for the three aggregations.
  const executions = executionProjection(db, filteredRuns, postgres, 'metrics');
  const metricSource = db.select('*').from('filtered_runs');
  // PostgreSQL resolves bare NULLs in these subqueries as text before UNION ALL.
  const summaryQuery = metricsQuery(db, metricSource, postgres)
    .select(db.raw('MIN(created_at) AS oldest_at'))
    .select(db.raw("'summary' AS kind, NULL AS id, NULL AS name, MAX(created_at) AS last_run"));
  const groupedMetrics = (kind: 'template' | 'user') => metricsQuery(db, metricSource, postgres, kind)
    .select(db.raw('MIN(created_at) AS oldest_at'))
    .select(db.raw('? AS kind', [kind]))
    .orderBy('total', 'desc').orderBy('id').limit(maxHistoryRows + 1);
  const metricColumns = [
    'total', 'completed', 'failed', 'cancelled', 'active', 'users', 'templates',
    'timed_completed', 'average_ms', 'p95_ms', 'oldest_at', 'kind', 'id', 'name', 'last_run',
  ];
  const metricRows = await run(db.withMaterialized('filtered_runs', executions)
    .from(summaryQuery.as('summary')).select(metricColumns)
    .unionAll([
      db.from(groupedMetrics('template').as('templates')).select(metricColumns),
      db.from(groupedMetrics('user').as('users')).select(metricColumns),
    ]));
  const summaryRow = metricRows.find(row => row.kind === 'summary')!;
  const templateRows = metricRows.filter(row => row.kind === 'template');
  const userRows = metricRows.filter(row => row.kind === 'user');
  const rollups = (results: typeof templateRows, kind: 'template' | 'user') =>
    results.slice(0, maxHistoryRows)
      .map(row => ({
        id: row.id as string,
        name: executionRollupName(kind, row.id, row.name),
        lastRun: isoDate(row.last_run),
        ...mapMetrics(row),
      }))
      .sort(compareExecutionRollups);
  return {
    summary: mapMetrics(summaryRow),
    templates: rollups(templateRows, 'template'),
    users: rollups(userRows, 'user'),
    rollupsTruncated: {
      templates: templateRows.length > maxHistoryRows,
      users: userRows.length > maxHistoryRows,
    },
    oldestAt: summaryRow.oldest_at ? isoDate(summaryRow.oldest_at) : undefined,
  };
}

export async function readDailyActivity(
  db: Knex,
  postgres: boolean,
  filteredRuns: Knex.QueryBuilder,
  range: Pick<ExecutionQuery, 'from' | 'to' | 'allTime'>,
  run: RunHistoryQuery,
): Promise<DailyActivity[]> {
  const date = postgres
    ? "to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')"
    : 'substr(created_at, 1, 10)';
  const source = db.from(filteredRuns.as('filtered_runs'));
  if (range.allTime) applyDateRange(source, 'created_at', postgres, range);
  const dailyRows = await run(source
    .select(db.raw(`${date} AS date`))
    .select(db.raw('COUNT(*) AS total'))
    .select(db.raw("SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed"))
    .select(db.raw("SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed"))
    .groupBy('date'));
  const counts = new Map(dailyRows.map(row => [row.date as string, {
    total: Number(row.total),
    completed: Number(row.completed),
    failed: Number(row.failed),
  }]));
  return buildDailyActivity(range, counts);
}
