import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '@backstage/frontend-plugin-api';
import type {
  ExecutionAnalytics,
  ExecutionQuery,
} from '@abayramli/backstage-plugin-template-pulse-common';
import { executionsApiRef } from '../../api/ExecutionsApi';
import type { DashboardSelection } from '../dashboardState';
import { getLoadError, type LoadError } from '../../api/loadError';

const LOADING_INDICATOR_DELAY_MS = 200;

export function useExecutionAnalytics(
  selection: DashboardSelection,
  revision: number,
) {
  const api = useApi(executionsApiRef);
  const {
    scope,
    range,
    allHistory,
    template,
    user,
    team,
    status,
    search,
    sortBy,
    sortDirection,
  } = selection;
  const resultQuery = useRef<{
    api: typeof api;
    query: ExecutionQuery;
    revision: number;
  }>();
  const [resultState, setResult] = useState<{
    data: ExecutionAnalytics;
    query: ExecutionQuery;
  }>();
  const result = resultState?.data;
  const [filterOptions, setFilterOptions] = useState<ExecutionAnalytics['facets']>({
    templates: [],
    users: [],
  });
  const [error, setError] = useState<LoadError>();
  const [loading, setLoading] = useState(true);
  const [updatingExecutions, setUpdatingExecutions] = useState(false);
  const [showLoadingIndicator, setShowLoadingIndicator] = useState(false);
  const from = `${range.start}T00:00:00.000Z`;
  const to = `${range.end.add({ days: 1 })}T00:00:00.000Z`;
  const analyticsQuery = useMemo<ExecutionQuery>(
    () => ({
      scope,
      from,
      to,
      templateRef: template === 'any' ? undefined : template,
      userRef: user === 'any' ? undefined : user,
      teamRef: team === 'any' ? undefined : team,
      allTime: allHistory,
    }),
    [scope, from, to, template, user, team, allHistory],
  );
  const querySearch = search.trim();
  const query = useMemo<ExecutionQuery>(
    () => ({
      ...analyticsQuery,
      status: status === 'any' ? undefined : status,
      query: querySearch,
      sortBy,
      sortDirection,
    }),
    [analyticsQuery, status, querySearch, sortBy, sortDirection],
  );

  useEffect(() => {
    const controller = new AbortController();
    const loaded = resultQuery.current;
    const executionsOnly =
      loaded?.api === api &&
      loaded.query === analyticsQuery &&
      loaded.revision === revision;
    setUpdatingExecutions(executionsOnly);
    setError(undefined);
    setLoading(true);
    setShowLoadingIndicator(false);
    const { signal } = controller;
    async function load() {
      if (executionsOnly && api.getExecutions) {
        const { items, page } = await api.getExecutions(query, signal);
        if (!signal.aborted)
          setResult(current =>
            current && { data: { ...current.data, items, page }, query },
          );
        return;
      }
      const data = await api.getAnalytics(query, signal);
      if (signal.aborted) return;
      resultQuery.current = { api, query: analyticsQuery, revision };
      setResult({ data, query });
      setFilterOptions(data.facets);
    }

    const indicatorTimer = setTimeout(
      () => setShowLoadingIndicator(true),
      LOADING_INDICATOR_DELAY_MS,
    );
    load()
      .catch(cause => {
        if (signal.aborted) return;
        // Keep the summary when only the run list failed to update.
        if (!executionsOnly) {
          resultQuery.current = undefined;
          setResult(undefined);
        }
        setError(getLoadError(cause, executionsOnly ? 'executions' : 'analytics'));
      })
      .finally(() => {
        clearTimeout(indicatorTimer);
        if (!signal.aborted) {
          setLoading(false);
          setShowLoadingIndicator(false);
        }
      });
    return () => {
      clearTimeout(indicatorTimer);
      controller.abort();
    };
  }, [api, analyticsQuery, query, revision]);

  const { loadTemplates, loadUsers } = useMemo(() => {
    if (result?.window.historySource !== 'database') return {};
    return {
      loadTemplates: api.getFacets?.bind(api, analyticsQuery, 'template'),
      loadUsers: api.getFacets?.bind(api, analyticsQuery, 'user'),
    };
  }, [api, analyticsQuery, result?.window.historySource]);

  return {
    result,
    runQuery: resultState?.query,
    filterOptions,
    loadTemplates,
    loadUsers,
    error,
    loading,
    updatingExecutions,
    showLoadingIndicator,
  };
}
