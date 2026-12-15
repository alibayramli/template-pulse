import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '@backstage/frontend-plugin-api';
import type {
  ExecutionAnalytics,
  ExecutionQuery,
} from '@abayramli/backstage-plugin-template-pulse-common';
import { executionsApiRef } from '../../api/ExecutionsApi';
import type { DashboardSelection } from '../dashboardState';
import { getLoadError, type LoadError } from '../../api/loadError';

const FILTER_DEBOUNCE_MS = 300;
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
  const previousRequest = useRef<{
    query: ExecutionQuery;
    revision: number;
  }>();
  const [resultState, setResult] = useState<{
    data: ExecutionAnalytics;
    query: ExecutionQuery;
  }>();
  const result = resultState?.data;
  const [facets, setFacets] = useState<ExecutionAnalytics['facets']>({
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
    const previous = previousRequest.current;
    const filtersChanged =
      previous && previous.revision === revision && previous.query !== query;
    const debounceMs =
      previous?.query.query !== query.query ? 0 : FILTER_DEBOUNCE_MS;
    const executionsOnly = Boolean(
      filtersChanged &&
        resultQuery.current?.api === api &&
        resultQuery.current.query === analyticsQuery &&
        resultQuery.current.revision === revision,
    );
    setUpdatingExecutions(executionsOnly);
    previousRequest.current = { query, revision };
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
      setFacets(data.facets);
    }

    let indicatorTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(
      () => {
        // Start feedback only once input settles and the backend is still busy.
        indicatorTimer = setTimeout(
          () => setShowLoadingIndicator(true),
          LOADING_INDICATOR_DELAY_MS,
        );
        load()
          .catch(cause => {
            if (!signal.aborted) {
              // Cohort numbers remain valid when only the detail filters failed.
              if (!executionsOnly) {
                resultQuery.current = undefined;
                setResult(undefined);
              }
              setError(
                getLoadError(cause, executionsOnly ? 'executions' : 'analytics'),
              );
            }
          })
          .finally(() => {
            clearTimeout(indicatorTimer);
            if (!signal.aborted) {
              setLoading(false);
              setShowLoadingIndicator(false);
            }
          });
      },
      filtersChanged ? debounceMs : 0,
    );
    return () => {
      clearTimeout(timer);
      clearTimeout(indicatorTimer);
      controller.abort();
    };
  }, [api, analyticsQuery, query, revision]);

  const searchFacets = useMemo(
    () =>
      result?.window.historySource === 'database'
        ? api.getFacets?.bind(api, analyticsQuery)
        : undefined,
    [api, analyticsQuery, result?.window.historySource],
  );

  return {
    result,
    runQuery: resultState?.query,
    facets,
    searchFacets,
    error,
    loading,
    updatingExecutions,
    showLoadingIndicator,
  };
}
