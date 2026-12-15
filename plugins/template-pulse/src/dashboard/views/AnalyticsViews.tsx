import { useLayoutEffect, useMemo, useRef } from 'react';
import { useRouteRef } from '@backstage/frontend-plugin-api';
import { parseEntityRef } from '@backstage/catalog-model';
import {
  Button,
  Cell,
  Link,
  Table,
  Text,
  Tooltip,
  TooltipTrigger,
  type ColumnConfig,
  type PagePagination,
} from '@backstage/ui';
import {
  executionSortFields,
  type ExecutionSortField,
  type ExecutionSortDirection,
  type Execution,
  type ExecutionRollup,
} from '@abayramli/backstage-plugin-template-pulse-common';
import { entityRouteRef, taskRouteRef } from '../../routes';
import {
  entityName,
  formatCount,
  formatDate,
  formatDuration,
  formatRate,
  pageLabel,
  runCount,
} from './history';
import {
  tablePageSizes,
  statusLabel,
  type TableSettings,
} from '../dashboardState';

function usePageStart(offset: number | undefined) {
  const section = useRef<HTMLElement>(null);
  const previous = useRef(offset);
  useLayoutEffect(() => {
    const table = section.current;
    if (
      previous.current !== offset &&
      table &&
      table.getBoundingClientRect().top < 0
    ) {
      table.scrollIntoView({ block: 'start' });
    }
    previous.current = offset;
  }, [offset]);
  return section;
}

function EntityLink({
  entityRef,
  kind,
  label,
}: {
  entityRef?: string;
  kind: 'template' | 'user';
  label?: string;
}) {
  const entityRoute = useRouteRef(entityRouteRef);
  let href: string | undefined;
  if (entityRoute && entityRef && entityRef !== 'unknown') {
    try {
      const ref = parseEntityRef(entityRef, { defaultKind: kind });
      href = entityRoute({
        kind: encodeURIComponent(ref.kind.toLowerCase()),
        namespace: encodeURIComponent(ref.namespace.toLowerCase()),
        name: encodeURIComponent(ref.name),
      });
    } catch {
      // Older retained tasks may have missing or malformed entity references.
    }
  }
  const text = label ?? entityName(entityRef, kind);
  return href ? (
    <Link href={href} title={entityRef}>
      {text}
    </Link>
  ) : (
    <Text>{text}</Text>
  );
}

// Table renderers must return a Cell directly for the accessible collection.
function entityCell({
  entityRef,
  kind,
  label,
}: {
  entityRef?: string;
  kind: 'template' | 'user';
  label?: string;
}) {
  return (
    <Cell>
      <div className="template-pulse-analytics-entity">
        <div className="template-pulse-analytics-entity-name">
          <EntityLink entityRef={entityRef} kind={kind} label={label} />
        </div>
      </div>
    </Cell>
  );
}

function numberCell({
  value,
  danger = false,
}: {
  value: string | number;
  danger?: boolean;
}) {
  return (
    <Cell className="template-pulse-analytics-number">
      <span
        className={danger ? 'template-pulse-analytics-failed' : undefined}
        title={String(value)}
      >
        {typeof value === 'number' ? formatCount(value) : value}
      </span>
    </Cell>
  );
}

function dateCell({ date }: { date: string }) {
  const time = new Date(date);
  return (
    <Cell>
      <time
        className="template-pulse-analytics-date"
        dateTime={date}
        title={`${formatDate(date)} UTC`}
      >
        <span>
          {time.toLocaleDateString(undefined, {
            timeZone: 'UTC',
            month: 'short',
            day: 'numeric',
            year: 'numeric',
          })}
        </span>
        <span className="template-pulse-analytics-secondary">
          {time.toLocaleTimeString(undefined, {
            timeZone: 'UTC',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          })}{' '}
          UTC
        </span>
      </time>
    </Cell>
  );
}

function successCell({ rate }: { rate?: number }) {
  return (
    <Cell className="template-pulse-analytics-number">
      <div
        className="template-pulse-analytics-success"
        title="Successful runs out of completed and failed runs."
      >
        <span>{formatRate(rate)}</span>
        {rate !== undefined && (
          <span className="template-pulse-analytics-success-track" aria-hidden="true">
            <span style={{ width: `${Math.max(0, Math.min(100, rate))}%` }} />
          </span>
        )}
      </div>
    </Cell>
  );
}

export function SummaryTable({
  rows,
  offset,
  total,
  kind,
  personal,
  selection,
  onChange,
  onSelect,
  isStale = false,
}: {
  rows: ExecutionRollup[];
  offset: number;
  total: number;
  kind: 'template' | 'user';
  personal?: boolean;
  selection: TableSettings;
  onChange: (selection: TableSettings) => void;
  onSelect: (id: string) => void;
  isStale?: boolean;
}) {
  const columns: ColumnConfig<ExecutionRollup>[] = [
    {
      id: 'name',
      label: kind === 'template' ? 'Template' : 'User',
      isRowHeader: true,
      isSortable: true,
      minWidth: 150,
      width: kind === 'user' ? '2fr' : '2.5fr',
      cell: row =>
        entityCell({
          entityRef: row.id,
          kind,
          label: row.name,
        }),
    },
    {
      id: 'total',
      label: 'Runs',
      isSortable: true,
      width: '1fr',
      minWidth: 68,
      cell: row => (
        <Cell className="template-pulse-analytics-number">
          <div className="template-pulse-analytics-run-count">
            <TooltipTrigger delay={200}>
              <Button
                className="template-pulse-analytics-run-button"
                variant="tertiary"
                size="small"
                aria-label={`View ${runCount(row.total)} for ${row.name}`}
                onPress={() => onSelect(row.id)}
                isDisabled={row.id === 'unknown' || isStale}
              >
                <span className="template-pulse-analytics-run-total">
                  {formatCount(row.total)}
                </span>
              </Button>
              <Tooltip style={{ width: 'max-content' }}>
                {formatCount(row.completed)} completed · {formatCount(row.failed)}{' '}
                failed · {formatCount(row.active)} active ·{' '}
                {formatCount(row.cancelled)} cancelled. View runs.
              </Tooltip>
            </TooltipTrigger>
          </div>
        </Cell>
      ),
    },
    {
      id: 'failed',
      label: 'Failed',
      isSortable: true,
      width: '1fr',
      minWidth: 68,
      cell: row => numberCell({ value: row.failed, danger: row.failed > 0 }),
    },
    {
      id: 'successRate',
      label: 'Success',
      isSortable: true,
      width: '1fr',
      minWidth: 84,
      cell: row => successCell({ rate: row.successRate }),
    },
    {
      id: kind === 'template' ? 'users' : 'templates',
      label: kind === 'template' ? 'Users' : 'Templates',
      isHidden: personal,
      isSortable: true,
      width: '1fr',
      minWidth: 96,
      cell: row =>
        numberCell({ value: kind === 'template' ? row.users : row.templates }),
    },
    {
      id: 'averageMs',
      label: 'Avg time',
      isSortable: true,
      width: '1fr',
      minWidth: 84,
      cell: row => numberCell({ value: formatDuration(row.averageMs) }),
    },
    {
      id: 'p95Ms',
      label: 'P95 time',
      isSortable: true,
      width: '1fr',
      minWidth: 84,
      cell: row => (
        <Cell className="template-pulse-analytics-number">
          <div
            className="template-pulse-analytics-duration"
            title="Timing includes successful runs only. 95% finished within this time."
          >
            <span title={formatDuration(row.p95Ms)}>
              {row.p95Ms === undefined ? '—' : formatDuration(row.p95Ms)}
            </span>
            <span className="template-pulse-analytics-secondary">
              {runCount(row.timedCompleted)}
            </span>
          </div>
        </Cell>
      ),
    },
    {
      id: 'lastRun',
      label: 'Last used',
      isSortable: true,
      width: '1.25fr',
      minWidth: 128,
      cell: row => dateCell({ date: row.lastRun }),
    },
  ];
  const { column, direction, pageSize } = selection;
  const page = offset / pageSize + 1;
  const section = usePageStart(offset);
  return (
    <section
      ref={section}
      className="template-pulse-analytics-table-surface"
      aria-label={kind === 'template' ? 'Template health' : 'User adoption'}
    >
      <Table
        className="template-pulse-analytics-table template-pulse-analytics-rollup-table"
        columnConfig={columns}
        data={rows}
        sort={{
          descriptor: { column, direction },
          onSortChange: sort => onChange({
            ...selection,
            column: String(sort.column),
            direction: sort.direction,
            page: 1,
          }),
        }}
        pagination={{
          type: 'page',
          offset,
          totalCount: total,
          pageSize,
          pageSizeOptions: tablePageSizes,
          showPageSizeOptions: true,
          hasNextPage: offset + pageSize < total,
          hasPreviousPage: page > 1,
          onNextPage: () => onChange({ ...selection, page: page + 1 }),
          onPreviousPage: () => onChange({ ...selection, page: page - 1 }),
          onPageSizeChange: size =>
            onChange({ ...selection, pageSize: size, page: 1 }),
          getLabel: () => pageLabel(offset, rows.length, total),
        }}
        isStale={isStale}
        emptyState={
          <Text color="secondary">No runs match these filters.</Text>
        }
      />
    </section>
  );
}

export function RunsTable({
  rows,
  pagination,
  userNames,
  isStale = false,
  sortBy,
  sortDirection,
  onSortChange,
}: {
  rows: Execution[];
  pagination: PagePagination;
  userNames?: Record<string, string>;
  isStale?: boolean;
  sortBy: ExecutionSortField;
  sortDirection: ExecutionSortDirection;
  onSortChange: (sort: {
    sortBy: ExecutionSortField;
    sortDirection: ExecutionSortDirection;
  }) => void;
}) {
  const taskLink = useRouteRef(taskRouteRef);
  const section = usePageStart(pagination.offset);
  const data = useMemo(
    () =>
      rows.map(row => ({
        ...row,
        userName:
          (row.userRef && userNames?.[row.userRef]) ||
          entityName(row.userRef, 'user'),
      })),
    [rows, userNames],
  );
  const columns: ColumnConfig<(typeof data)[number]>[] = [
    {
      id: 'templateName',
      label: 'Template',
      isRowHeader: true,
      isSortable: true,
      minWidth: 180,
      width: '1.6fr',
      cell: row =>
        entityCell({
          entityRef: row.templateRef,
          kind: 'template',
          label: row.templateName,
        }),
    },
    {
      id: 'status',
      label: 'Status',
      isSortable: true,
      width: '1fr',
      minWidth: 116,
      cell: row => (
        <Cell>
          <span className="template-pulse-analytics-status" data-status={row.status}>
            <span aria-hidden="true" />
            {statusLabel(row.status)}
          </span>
        </Cell>
      ),
    },
    {
      id: 'userRef',
      label: 'User',
      isSortable: true,
      minWidth: 140,
      width: '1.4fr',
      cell: row =>
        entityCell({
          entityRef: row.userRef,
          kind: 'user',
          label: row.userName,
        }),
    },
    {
      id: 'createdAt',
      label: 'Created',
      isSortable: true,
      width: '0.8fr',
      minWidth: 112,
      cell: row => dateCell({ date: row.createdAt }),
    },
    {
      id: 'durationMs',
      label: 'Elapsed',
      isSortable: true,
      width: '1fr',
      minWidth: 128,
      cell: row => numberCell({ value: formatDuration(row.durationMs) }),
    },
    {
      id: 'id',
      label: 'Task',
      width: '1.4fr',
      minWidth: 128,
      cell: row => (
        <Cell>
          <div className="template-pulse-analytics-task" title={row.id}>
            {taskLink ? (
              <Link
                href={taskLink({ taskId: encodeURIComponent(row.id) })}
                aria-label={`Open task ${row.id}`}
              >
                {row.id.slice(-8)} ↗
              </Link>
            ) : (
              <span>{row.id.slice(-8)}</span>
            )}
          </div>
        </Cell>
      ),
    },
  ];
  return (
    <section ref={section} className="template-pulse-analytics-table-surface" aria-label="Runs">
      {sortBy === 'userRef' && (
        <Text variant="body-small" color="secondary">
          Users are sorted by catalog reference.
        </Text>
      )}
      <Table
        className="template-pulse-analytics-table template-pulse-analytics-runs-table"
        columnConfig={columns}
        data={data}
        pagination={pagination}
        sort={{
          descriptor: { column: sortBy, direction: sortDirection },
          onSortChange: descriptor => {
            const field = String(descriptor.column) as ExecutionSortField;
            if (executionSortFields.includes(field) && descriptor.direction)
              onSortChange({ sortBy: field, sortDirection: descriptor.direction });
          },
        }}
        isStale={isStale}
        emptyState={
          <Text color="secondary">No runs match these filters.</Text>
        }
      />
    </section>
  );
}
