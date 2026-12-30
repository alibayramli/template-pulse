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
    status: statusOptions.some(option => option.id === status)
      ? status!
      : 'any',
    search: value('q', '', 200),
    runOffset: Number.isSafeInteger(runOffset) && runOffset > 0 ? runOffset : 0,
    runPageSize: runPageSizes.includes(runPageSize) ? runPageSize : 20,
    sortBy: executionSortFields.includes(sortBy as ExecutionSortField)
      ? (sortBy as ExecutionSortField)
      : 'createdAt',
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

export function writeSelection(
  params: URLSearchParams,
  selection: DashboardSelection,
) {
  const next = new URLSearchParams(params);
  for (const key of [
    'scope',
    'from',
    'to',
    'allTime',
    'template',
    'user',
    'team',
    'status',
    'q',
    'runOffset',
    'runPageSize',
    'view',
    'sortBy',
    'sortDirection',
    'tableSort',
    'tableDirection',
    'page',
    'pageSize',
  ])
    next.delete(key);
  next.set('scope', selection.scope);
  next.set('from', selection.range.start.toString());
  next.set('to', selection.range.end.toString());
  if (selection.allHistory) next.set('allTime', 'true');
  if (selection.template !== 'any') next.set('template', selection.template);
  if (selection.scope === 'all' && selection.user !== 'any')
    next.set('user', selection.user);
  if (selection.scope === 'all' && selection.team !== 'any')
    next.set('team', selection.team);
  if (selection.status !== 'any') next.set('status', selection.status);
  if (selection.search) next.set('q', selection.search);
  if (selection.runOffset) next.set('runOffset', String(selection.runOffset));
  if (selection.runPageSize !== 20)
    next.set('runPageSize', String(selection.runPageSize));
  if (selection.sortBy !== 'createdAt') next.set('sortBy', selection.sortBy);
  if (selection.sortDirection !== 'descending')
    next.set('sortDirection', selection.sortDirection);
  if (selection.view !== 'runs') {
    const { column, direction, page, pageSize } = selection.table;
    if (column !== 'total') next.set('tableSort', column);
    if (direction !== 'descending') next.set('tableDirection', direction);
    if (page > 1) next.set('page', String(page));
    if (pageSize !== 10) next.set('pageSize', String(pageSize));
  }
  if (
    selection.view !== 'templates' &&
    (selection.view !== 'users' || selection.scope === 'all')
  )
    next.set('view', selection.view);
  return next;
}
