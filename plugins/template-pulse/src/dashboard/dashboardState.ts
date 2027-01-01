import { parseDate, today, type CalendarDate } from '@internationalized/date';
import {
  executionStatusLabels,
  executionSortFields,
  type ExecutionAccess,
  type ExecutionScope,
  type ExecutionSortField,
  type ExecutionSortDirection,
} from '@abayramli/backstage-plugin-template-pulse-common';

export const statusOptions = [
  { id: 'any', label: 'All statuses' },
  ...Object.entries(executionStatusLabels).map(([id, label]) => ({
    id,
    label,
  })),
];

export type TableSettings = {
  column: string;
  direction: ExecutionSortDirection;
  page: number;
  pageSize: number;
};

export const tablePageSizes = [10, 20, 50];
export const runPageSizes = [20, 50, 100];

export type DashboardSelection = {
  scope: ExecutionScope;
  range: { start: CalendarDate; end: CalendarDate };
  allHistory: boolean;
  template: string;
  user: string;
  team: string;
  /** Execution list filters; preserved across tabs without changing analytics. */
  status: string;
  search: string;
  runOffset: number;
  runPageSize: number;
  sortBy: ExecutionSortField;
  sortDirection: ExecutionSortDirection;
  table: TableSettings;
  view: 'templates' | 'users' | 'runs';
};

export type ChangeSelection = (
  changes: Partial<DashboardSelection>,
  replace?: boolean,
) => void;

export function recentRange(days: number, end = today('UTC')) {
  return { start: end.subtract({ days: days - 1 }), end };
}

export function validateRange(
  { start, end }: DashboardSelection['range'],
  currentDate = today('UTC'),
) {
  if (start.compare(end) > 0)
    return 'The end date cannot be before the start date.';
  if (start.add({ days: 365 }).compare(end) < 0)
    return 'Choose a range of up to 366 days.';
  if (end.compare(currentDate) > 0) return 'Choose today or an earlier end date.';
  return undefined;
}

// The URL is the single source of truth, including browser Back/Forward.
export function readSelection(
  params: URLSearchParams,
  access?: ExecutionAccess,
  currentDate = today('UTC'),
): DashboardSelection {
  const scope =
    access?.canReadAll && (params.get('scope') !== 'mine' || !access.canReadOwn)
      ? 'all'
      : 'mine';
  let range = recentRange(30, currentDate);
  const from = params.get('from');
  const to = params.get('to');
  if (
    from &&
    to &&
    /^\d{4}-\d{2}-\d{2}$/.test(from) &&
    /^\d{4}-\d{2}-\d{2}$/.test(to)
  ) {
    try {
      const dates = { start: parseDate(from), end: parseDate(to) };
      if (!validateRange(dates, currentDate)) range = dates;
    } catch {
      // An old or edited link can always recover to the default date range.
    }
  }
  const value = (key: string, fallback: string, length = 255) => {
    const input = params.get(key);
    return input && input.length <= length ? input : fallback;
  };
  const view = params.get('view');
  const status = params.get('status');
  const sortBy = params.get('sortBy');
  const column = params.get('tableSort');
  const pageSize = Number(params.get('pageSize'));
  const page = Number(params.get('page'));
  const runOffset = Number(params.get('runOffset'));
  const runPageSize = Number(params.get('runPageSize'));
  const tableFields = [
    'name', 'total', 'failed', 'successRate', 'averageMs', 'p95Ms', 'lastRun',
  ];
  if (scope === 'all')
    tableFields.push(view === 'users' ? 'templates' : 'users');
  return {
    scope,
    range,
    allHistory: Boolean(
      access?.canSearchHistory && params.get('allTime') === 'true',
    ),
    template: value('template', 'any'),
    user: scope === 'all' ? value('user', 'any') : 'any',
    team: scope === 'all' ? value('team', 'any') : 'any',
    status: statusOptions.find(option => option.id === status)?.id ?? 'any',
    search: value('q', '', 200),
    runOffset: Number.isSafeInteger(runOffset) && runOffset > 0 ? runOffset : 0,
    runPageSize: runPageSizes.includes(runPageSize) ? runPageSize : 20,
    sortBy: executionSortFields.find(field => field === sortBy) ?? 'createdAt',
    sortDirection:
      params.get('sortDirection') === 'ascending' ? 'ascending' : 'descending',
    table: {
      column: column && tableFields.includes(column) ? column : 'total',
      direction:
        params.get('tableDirection') === 'ascending' ? 'ascending' : 'descending',
      page: Number.isSafeInteger(page) && page > 0 ? page : 1,
      pageSize: tablePageSizes.includes(pageSize) ? pageSize : 10,
    },
    view:
      view === 'runs' || (view === 'users' && scope === 'all')
        ? view
        : 'templates',
  };
}

export function updateSelection(
  previous: DashboardSelection,
  changes: Partial<DashboardSelection>,
): DashboardSelection {
  const table = { ...previous.table, page: 1 };
  if (changes.view || changes.scope) {
    table.column = 'total';
    table.direction = 'descending';
  }
  const keepRunPage =
    changes.table ||
    (changes.view && changes.search === undefined && !changes.scope);
  return {
    ...previous,
    runOffset: keepRunPage ? previous.runOffset : 0,
    table,
    ...changes,
  };
}

export function writeSelection(
  params: URLSearchParams,
  selection: DashboardSelection,
) {
  const next = new URLSearchParams(params);
  function set(
    key: string,
    value: string | number | boolean | undefined,
    defaultValue?: string | number | boolean,
  ) {
    next.delete(key);
    if (value !== undefined && value !== defaultValue) next.set(key, String(value));
  }
  const { scope, range, view } = selection;
  const table = view === 'runs' ? undefined : selection.table;
  set('scope', scope);
  set('from', range.start.toString());
  set('to', range.end.toString());
  set('allTime', selection.allHistory, false);
  set('template', selection.template, 'any');
  set('user', scope === 'all' ? selection.user : undefined, 'any');
  set('team', scope === 'all' ? selection.team : undefined, 'any');
  set('status', selection.status, 'any');
  set('q', selection.search, '');
  set('runOffset', selection.runOffset, 0);
  set('runPageSize', selection.runPageSize, 20);
  set('sortBy', selection.sortBy, 'createdAt');
  set('sortDirection', selection.sortDirection, 'descending');
  set('tableSort', table?.column, 'total');
  set('tableDirection', table?.direction, 'descending');
  set('page', table?.page, 1);
  set('pageSize', table?.pageSize, 10);
  set('view', view === 'users' && scope === 'mine' ? undefined : view, 'templates');
  return next;
}
