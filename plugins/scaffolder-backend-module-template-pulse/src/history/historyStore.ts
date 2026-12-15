import type { Knex } from 'knex';
import type { CacheService } from '@backstage/backend-plugin-api';
import { InputError, NotAllowedError, ServiceUnavailableError } from '@backstage/errors';
import {
  AuthorizeResult,
  type QueryPermissionResponse,
} from '@backstage/plugin-permission-common';
import type {
  Execution,
  ExecutionAnalytics,
  ExecutionFacet,
  ExecutionFacetPage,
} from '@abayramli/backstage-plugin-template-pulse-common';
import {
  executionProjection,
  FILTER_OPTION_LIMIT,
  filterOptionsQuery,
  type FilterSearch,
  filterExecutionDetails,
  isoDate,
  orderExecutionDetails,
  readDailyActivity,
  readSummaryAndRollups,
} from './historySql';
import { executionSources, type HistoryQuery } from './historySources';
import { HistoryWorkload, type RunHistoryQuery } from './historyWorkload';
import { HistorySnapshots, MAX_SNAPSHOT_IDS, snapshotBinding } from './historySnapshots';

/** Read-only adapter for the standard Scaffolder SQL task store. */
export class DatabaseHistoryStore {
  private database?: Promise<Knex>;
  private readonly workload = new HistoryWorkload();
  private readonly snapshots: HistorySnapshots;

  constructor(
    private readonly getClient: () => Promise<Knex>,
    private readonly maxHistoryRows = 10_000,
    options: { cache?: CacheService } = {},
  ) {
    this.snapshots = new HistorySnapshots(options.cache);
    if (
      !Number.isInteger(maxHistoryRows) ||
      maxHistoryRows < 1 ||
      maxHistoryRows > 100_000
    ) {
      throw new Error(
        'templatePulse.maxHistoryRows must be an integer between 1 and 100000.',
      );
    }
  }

  /** Called after Scaffolder startup, when its own migrations have completed. */
  async initialize(): Promise<void> {
    await this.getDatabase();
  }

  private getDatabase(): Promise<Knex> {
    this.database ??= this.validateDatabase().catch(error => {
      this.database = undefined;
      throw error;
    });
    return this.database;
  }

  private async validateDatabase(): Promise<Knex> {
    const db = await this.getClient();
    const client = db.client.config.client;
    if (
      !['pg', 'postgres', 'postgresql', 'better-sqlite3', 'sqlite3'].includes(
        client,
      )
    ) {
      throw new Error(
        'Database history supports PostgreSQL and SQLite Scaffolder task stores.',
      );
    }
    // Scaffolder owns these tables and migrations, as well as the connection pool.
    const [taskColumns, eventColumns] = await Promise.all([
      db('tasks').columnInfo(),
      db('task_events').columnInfo(),
    ]);
    if (
      !['id', 'spec', 'status', 'created_at', 'created_by'].every(
        key => key in taskColumns,
      ) ||
      !['task_id', 'body', 'event_type', 'created_at'].every(
        key => key in eventColumns,
      )
    ) {
      throw new Error(
        'The Scaffolder task store schema is incompatible with database history. Check that Scaffolder migrations have completed and use service history for custom task stores.',
      );
    }
    return db;
  }

  async search(
    query: HistoryQuery,
    callerRef: string,
    decision: QueryPermissionResponse,
    limit: number,
    signal?: AbortSignal,
  ): Promise<ExecutionAnalytics> {
    this.validateAccess(query, decision);
    signal?.throwIfAborted();
    const binding = snapshotBinding(query, callerRef, decision, limit);
    const snapshot = query.cursor
      ? await this.snapshots.read(query.cursor, binding)
      : undefined;
    const db = await this.getDatabase();
    const postgres = this.isPostgres(db);
    const result = await this.workload.run(
      db,
      postgres,
      signal,
      (transaction, run) => this.searchDatabase(transaction, postgres, query, callerRef, decision, limit, run, snapshot),
    );
    await this.setNextCursor(
      result.analytics.page, result.snapshotIds, binding, callerRef, snapshot?.id,
    );
    return result.analytics;
  }

  async searchExecutions(
    query: HistoryQuery,
    callerRef: string,
    decision: QueryPermissionResponse,
    limit: number,
    signal?: AbortSignal,
  ): Promise<Pick<ExecutionAnalytics, 'items' | 'page'>> {
    this.validateAccess(query, decision);
    if (query.cursor || query.offset)
      throw new InputError('Run search starts on the first page.');
    signal?.throwIfAborted();
    const db = await this.getDatabase();
    const postgres = this.isPostgres(db);
    const { items, page, snapshotIds } = await this.workload.run(
      db, postgres, signal, async (transaction, run) => {
        const sources = executionSources(transaction, postgres, query, callerRef, decision);
        if (!postgres) await this.guardSqliteRows(transaction, sources.filteredRuns, run);
        return this.readMatchingPage(transaction, postgres, sources, query, limit, run);
      },
    );
    const binding = snapshotBinding(query, callerRef, decision, limit);
    await this.setNextCursor(page, snapshotIds, binding, callerRef);
    return { items, page };
  }

  async searchPage(
    query: HistoryQuery,
    callerRef: string,
    decision: QueryPermissionResponse,
    limit: number,
    signal?: AbortSignal,
  ): Promise<Pick<ExecutionAnalytics, 'items' | 'page'>> {
    this.validateAccess(query, decision);
    if (!query.cursor) throw new InputError('A history cursor is required.');
    signal?.throwIfAborted();
    const binding = snapshotBinding(query, callerRef, decision, limit);
    const { id, ids, offset } = await this.snapshots.read(query.cursor, binding);
    const db = await this.getDatabase();
    const postgres = this.isPostgres(db);
    const nextOffset = offset + limit;
    const items = await this.workload.run(db, postgres, signal, (transaction, run) => {
      const { pageMetadata } = executionSources(transaction, postgres, query, callerRef, decision);
      return this.readPageItems(transaction, postgres, pageMetadata, ids.slice(offset, nextOffset), query, run);
    });
    const page: ExecutionAnalytics['page'] = {
      offset,
      limit,
      total: ids.length,
      hasMore: nextOffset < ids.length,
    };
    if (page.hasMore) page.nextCursor = `${id}.${nextOffset}`;
    return { items, page };
  }

  private validateAccess(query: HistoryQuery, decision: QueryPermissionResponse) {
    if (query.teamRef && !query.teamMembers)
      throw new InputError(
        'Team membership must be resolved before reading history',
      );
    if (decision.result === AuthorizeResult.DENY)
      throw new NotAllowedError('Scaffolder task access denied');
    if (
      decision.result === AuthorizeResult.CONDITIONAL &&
      (decision.pluginId !== 'scaffolder' ||
        decision.resourceType !== 'scaffolder-task')
    ) {
      throw new NotAllowedError(
        'Unsupported Scaffolder task permission decision',
      );
    }
  }

  private isPostgres(db: Knex) {
    return ['pg', 'postgres', 'postgresql'].includes(db.client.config.client);
  }

  private async guardSqliteRows(db: Knex, source: Knex.QueryBuilder, run: RunHistoryQuery) {
    // Native synchronous SQLite statements cannot be interrupted by a timer.
    // Check a bounded set of IDs before timing projections or filter queries.
    const bounded = source.clone().clearSelect().select('t.id').limit(50_001);
    const count = await run(db.from(bounded.as('bounded_history')).count({ total: '*' }).first());
    if (Number(count?.total ?? 0) > 50_000)
      throw new ServiceUnavailableError('SQLite history analytics cover up to 50000 runs per request. Narrow the date range or filters and try again.');
  }

  async searchFilterOptions(
    query: HistoryQuery,
    callerRef: string,
    decision: QueryPermissionResponse,
    options: FilterSearch,
    signal?: AbortSignal,
  ): Promise<ExecutionFacetPage> {
    this.validateAccess(query, decision);
    const db = await this.getDatabase();
    const postgres = this.isPostgres(db);
    return this.workload.run(db, postgres, signal, (transaction, run) =>
      this.readFilterOptions(transaction, postgres, query, callerRef, decision, run, options),
    );
  }

  private async readFilterOptions(
    db: Knex,
    postgres: boolean,
    query: HistoryQuery,
    callerRef: string,
    decision: QueryPermissionResponse,
    run: RunHistoryQuery,
    options: FilterSearch,
  ): Promise<ExecutionFacetPage> {
    const { filteredRuns } = executionSources(
      db, postgres, query, callerRef, decision, options.filter,
    );
    if (!postgres) await this.guardSqliteRows(db, filteredRuns, run);
    const choices = await run(filterOptionsQuery(db, filteredRuns, options));
    return {
      items: choices.slice(0, FILTER_OPTION_LIMIT).map(row => ({
        id: row.id,
        name: options.userNames?.get(row.id) ?? row.name,
      })),
      hasMore: choices.length > FILTER_OPTION_LIMIT,
    };
  }

  private async readPageItems(
    db: Knex,
    postgres: boolean,
    metadata: Knex.QueryBuilder,
    ids: string[] | Knex.QueryBuilder,
    query: HistoryQuery,
    run: RunHistoryQuery,
  ): Promise<Execution[]> {
    const executions = executionProjection(db, metadata.whereIn('t.id', ids), postgres);
    const details = db.from(executions.as('page')).select('*');
    const rows = await run(Array.isArray(ids) ? details : orderExecutionDetails(details, query));
    if (Array.isArray(ids)) {
      const positions = new Map(ids.map((id, index) => [id, index]));
      rows.sort((a, b) => positions.get(a.id)! - positions.get(b.id)!);
    }
    return rows.map(row => ({
      id: row.id,
      status: row.status,
      templateRef: row.template_ref,
      templateName: row.template_name,
      userRef: row.user_ref ?? undefined,
      createdAt: isoDate(row.created_at),
      durationMs:
        row.duration_ms === null || row.duration_ms === undefined
          ? undefined
          : Number(row.duration_ms),
    }));
  }

  private async setNextCursor(
    page: ExecutionAnalytics['page'],
    snapshotIds: string[] | undefined,
    binding: string,
    callerRef: string,
    snapshotId?: string,
  ) {
    if (!page.hasMore) return;
    const id = snapshotId ?? (
      snapshotIds && await this.snapshots.create(snapshotIds, binding, callerRef)
    );
    if (id) page.nextCursor = `${id}.${page.offset + page.limit}`;
    else page.continuationUnavailable = true;
  }

  private async readMatchingPage(
    db: Knex,
    postgres: boolean,
    sources: ReturnType<typeof executionSources>,
    query: HistoryQuery,
    limit: number,
    run: RunHistoryQuery,
    snapshot?: { ids: string[]; offset: number },
    summaryTotal?: number,
  ) {
    const details = filterExecutionDetails(
      db.from(sources.filteredRuns.clone().as('filtered_runs')), query,
    );
    const offset = snapshot?.offset ?? query.offset ?? 0;
    const knownTotal = snapshot?.ids.length ??
      (query.status || query.query ? undefined : summaryTotal);
    const total = knownTotal ?? Number(
      (await run(details.clone().count({ total: '*' }).first()))?.total ?? 0,
    );
    const page: ExecutionAnalytics['page'] = {
      offset, limit, total, hasMore: offset + limit < total,
    };
    let snapshotIds: string[] | undefined;
    let ids: string[] | Knex.QueryBuilder;
    if (snapshot) {
      ids = snapshot.ids.slice(offset, offset + limit);
    } else {
      // Only elapsed sorting needs completion events for every matching execution.
      let sortableDetails = details;
      if (query.sortBy === 'durationMs') {
        const executions = executionProjection(db, sources.filteredRuns, postgres);
        sortableDetails = filterExecutionDetails(db.from(executions.as('filtered_runs')), query);
      }
      const orderedIds = orderExecutionDetails(sortableDetails.select('id'), query);
      if (page.hasMore && total <= MAX_SNAPSHOT_IDS) {
        const rows: { id: string }[] = await run(orderedIds.limit(MAX_SNAPSHOT_IDS));
        snapshotIds = rows.map(row => row.id);
        ids = snapshotIds.slice(offset, offset + limit);
      } else {
        ids = orderedIds.limit(limit).offset(offset);
      }
    }
    const items = await this.readPageItems(db, postgres, sources.pageMetadata, ids, query, run);
    return { items, page, snapshotIds };
  }

  private async searchDatabase(
    db: Knex,
    postgres: boolean,
    query: HistoryQuery,
    callerRef: string,
    decision: QueryPermissionResponse,
    limit: number,
    run: RunHistoryQuery,
    snapshot?: { id: string; ids: string[]; offset: number },
  ): Promise<{ analytics: ExecutionAnalytics; snapshotIds?: string[] }> {
    // A transaction has one connection; execute its statements sequentially.
    const sources = executionSources(db, postgres, query, callerRef, decision);
    if (!postgres) {
      await this.guardSqliteRows(db, sources.filteredRuns, run);
    }
    const { summary, templates, users, rollupsTruncated, oldestAt } = await readSummaryAndRollups(
      db, postgres, sources.filteredRuns, this.maxHistoryRows, run,
    );
    // A dropdown ignores its own selection, so we can only reuse a complete, unfiltered list.
    const loadChoices = (filter: ExecutionFacet) =>
      this.readFilterOptions(db, postgres, query, callerRef, decision, run, { filter });
    const templateChoices =
      !query.templateRef && !rollupsTruncated.templates && templates.length <= FILTER_OPTION_LIMIT
        ? { items: templates, hasMore: false }
        : await loadChoices('template');
    // User rollups can include an extra group for tasks with no creator.
    const userChoices =
      !query.userRef && !rollupsTruncated.users &&
      users.length <= FILTER_OPTION_LIMIT && users.length === summary.users
        ? { items: users, hasMore: false }
        : await loadChoices('user');
    const { items, page, snapshotIds } = await this.readMatchingPage(
      db, postgres, sources, query, limit, run, snapshot, summary.total,
    );
    const activity = await readDailyActivity(db, postgres, sources.filteredRuns, query, run);
    return { snapshotIds, analytics: {
      scope: query.scope,
      items,
      summary,
      templates,
      users,
      rollupsTruncated,
      activity,
      page,
      facets: {
        templates: templateChoices.items
          .map(({ id, name }) => ({ id, name }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        users: userChoices.items.map(row => row.id).sort(),
        hasMore: { templates: templateChoices.hasMore, users: userChoices.hasMore },
      },
      window: {
        historySource: 'database' as const,
        limit,
        scanned: summary.total,
        sourceTotal: query.allTime && !query.templateRef ? summary.total : undefined,
        truncated: false,
        oldestAt,
        generatedAt: new Date().toISOString(),
      },
    } };
  }
}
