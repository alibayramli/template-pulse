import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '@backstage/frontend-plugin-api';
import type {
  ExecutionAnalytics,
  ExecutionFacet,
  ExecutionQuery,
} from '@abayramli/backstage-plugin-template-pulse-common';
import { executionsApiRef } from './api';
import type { DashboardSelection } from './dashboardState';
import { getLoadError, type LoadError } from './loadError';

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
  const [loadingMore, setLoadingMore] = useState(false);
  const requestController = useRef<AbortController>();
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
  const [userNames, setUserNames] = useState<Record<string, string>>({});
  const resolvedUsers = useRef(new Set<string>());
  const [teams, setTeams] = useState<{ id: string; name: string }[]>([]);
  const [teamsError, setTeamsError] = useState(false);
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
  const invalidRange =
    Date.parse(to) - Date.parse(from) > 366 * 86_400_000 ||
    range.start.compare(range.end) > 0;

  const userRefs = useMemo(
    () => [...new Set([...facets.users, ...(user === 'any' ? [] : [user])])],
    [facets.users, user],
  );
  useEffect(() => {
    resolvedUsers.current.clear();
  }, [api, revision]);
  useEffect(() => {
    if (scope !== 'all' || !api.getTeams) return undefined;
    const controller = new AbortController();
    setTeamsError(false);
    api
      .getTeams(controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setTeams(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setTeamsError(true);
      });
    return () => controller.abort();
  }, [api, scope, revision]);
  useEffect(() => {
    if (!api.getUserNames) return undefined;
    const refs = new Set([
      ...userRefs,
      ...(result?.users.map(row => row.id) ?? []),
      ...(result?.items.flatMap(row => (row.userRef ? [row.userRef] : [])) ??
        []),
    ]);
    const missing = [...refs].filter(
      ref => ref !== 'unknown' && !resolvedUsers.current.has(ref),
    );
    if (!missing.length) return undefined;
    const controller = new AbortController();
    api
      .getUserNames(missing, controller.signal)
      .then(names => {
        if (controller.signal.aborted) return;
        missing.forEach(ref => resolvedUsers.current.add(ref));
        setUserNames(previous => {
          const next = { ...previous };
          missing.forEach(ref => delete next[ref]);
          return { ...next, ...names };
        });
      })
      .catch(() => {
        // Catalog labels are optional; retained references remain selectable.
      });
    return () => controller.abort();
  }, [api, userRefs, result, revision]);

  useEffect(() => {
    const controller = new AbortController();
    requestController.current = controller;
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
    setLoading(!invalidRange);
    setShowLoadingIndicator(false);
    setLoadingMore(false);
    if (invalidRange) return () => controller.abort();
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
  }, [api, analyticsQuery, query, revision, invalidRange]);

  const searchFacets = useCallback(
    (facet: ExecutionFacet, searchTerm: string, signal: AbortSignal) => {
      if (!api.getFacets) throw new Error('Filter search is unavailable');
      return api.getFacets(analyticsQuery, facet, searchTerm, signal);
    },
    [api, analyticsQuery],
  );

  const loadMore = async () => {
    if (
      !result?.page.hasMore ||
      resultState?.query !== query ||
      !requestController.current ||
      requestController.current.signal.aborted ||
      loading ||
      invalidRange ||
      loadingMore
    )
      return;
    if (!result.page.nextCursor) {
      setError(
        getLoadError(
          new Error('History cursor unavailable. Reload this view.'),
          'pagination',
        ),
      );
      return;
    }
    const controller = requestController.current;
    setLoadingMore(true);
    setError(undefined);
    try {
      const pageQuery = { ...query, cursor: result.page.nextCursor };
      const data = api.getExecutionPage
        ? await api.getExecutionPage(pageQuery, controller.signal)
        : await api.getAnalytics(pageQuery, controller.signal);
      if (!controller.signal.aborted)
        setResult(previous =>
          previous?.query === query
            ? {
                query,
                data: {
                  ...previous.data,
                  page: data.page,
                  items: [
                    ...new Map(
                      [...previous.data.items, ...data.items].map(item => [
                        item.id,
                        item,
                      ]),
                    ).values(),
                  ],
                },
              }
            : previous,
        );
    } catch (cause) {
      if (!controller.signal.aborted) setError(getLoadError(cause, 'pagination'));
    } finally {
      if (!controller.signal.aborted) setLoadingMore(false);
    }
  };

  return {
    result,
    runQuery: resultState?.query,
    facets,
    searchFacets:
      result?.window.historySource === 'database' && api.getFacets && !invalidRange
        ? searchFacets
        : undefined,
    userRefs,
    userNames,
    teams,
    teamsError,
    error,
    loading,
    loadingMore,
    updatingExecutions,
    showLoadingIndicator,
    invalidRange,
    loadMore,
  };
}
