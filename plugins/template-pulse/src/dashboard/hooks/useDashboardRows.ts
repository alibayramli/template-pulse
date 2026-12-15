import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '@backstage/frontend-plugin-api';
import type {
  Execution,
  ExecutionAnalytics,
  ExecutionRollup,
} from '@abayramli/backstage-plugin-template-pulse-common';
import { executionsApiRef } from '../../api/ExecutionsApi';
import type { DashboardSelection } from '../dashboardState';
import { entityName, sortRows } from '../views/history';

function withUserNames(rows: ExecutionRollup[], names: Record<string, string>) {
  return rows.map(row => ({
    ...row,
    name: names[row.id] ?? entityName(row.id, 'user'),
  }));
}

export function useDashboardRows(
  selection: DashboardSelection,
  result: ExecutionAnalytics | undefined,
  filterUsers: string[],
  visibleRuns: Execution[],
  revision: number,
) {
  const api = useApi(executionsApiRef);
  const { view, user: selectedUser, table } = selection;
  const { column, direction, page, pageSize } = table;
  const [userNames, setUserNames] = useState<Record<string, string>>({});
  const resolved = useRef(new Set<string>());
  const userRefs = useMemo(() => {
    const refs = new Set(filterUsers);
    if (selectedUser !== 'any') refs.add(selectedUser);
    return [...refs];
  }, [filterUsers, selectedUser]);

  // Only a name sort needs display names before pagination.
  const rows = view === 'runs' ? undefined : result?.[view];
  const namesForSort = view === 'users' && column === 'name' ? userNames : undefined;
  const sorted = useMemo(() => {
    if (!rows) return [];
    const data = namesForSort ? withUserNames(rows, namesForSort) : rows;
    return sortRows(data, { column, direction });
  }, [rows, namesForSort, column, direction]);
  const total = sorted.length;
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const offset = (Math.min(page, lastPage) - 1) * pageSize;
  const visible = useMemo(
    () => sorted.slice(offset, offset + pageSize),
    [sorted, offset, pageSize],
  );
  const userRows = namesForSort ? rows : visible;
  const users = view === 'users' ? userRows : undefined;
  const runs = view === 'runs' ? visibleRuns : undefined;

  useEffect(() => {
    resolved.current.clear();
    setUserNames({});
  }, [api, revision]);

  useEffect(() => {
    if (!api.getUserNames) return undefined;
    const refs = new Set(userRefs);
    users?.forEach(row => refs.add(row.id));
    runs?.forEach(row => {
      if (row.userRef) refs.add(row.userRef);
    });
    refs.delete('unknown');
    const missing = [...refs].filter(ref => !resolved.current.has(ref));
    if (!missing.length) return undefined;
    const controller = new AbortController();
    api
      .getUserNames(missing, controller.signal)
      .then(names => {
        if (controller.signal.aborted) return;
        resolved.current = refs;
        setUserNames(previous => {
          const next = { ...names };
          for (const ref of refs) {
            if (!next[ref] && previous[ref]) next[ref] = previous[ref];
          }
          return next;
        });
      })
      .catch(() => {
        // Retained runs remain usable by reference when the catalog is down.
      });
    return () => controller.abort();
  }, [api, userRefs, users, runs, revision]);

  return {
    userRefs,
    userNames,
    summaryPage: {
      rows: view === 'users' && !namesForSort
        ? withUserNames(visible, userNames)
        : visible,
      offset,
      total,
    },
  };
}
