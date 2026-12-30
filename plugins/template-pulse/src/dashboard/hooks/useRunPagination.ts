import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '@backstage/frontend-plugin-api';
import type { PagePagination } from '@backstage/ui';
import type {
  ExecutionAnalytics,
  ExecutionQuery,
} from '@abayramli/backstage-plugin-template-pulse-common';
import { executionsApiRef } from '../../api/ExecutionsApi';
import { pageLabel } from '../views/history';
import { getLoadError, type LoadError } from '../../api/loadError';
import {
  runPageSizes,
  type ChangeSelection,
  type DashboardSelection,
} from '../dashboardState';

type RunPage = Pick<ExecutionAnalytics, 'items' | 'page'>;

export function useRunPagination(
  first: RunPage | undefined,
  query: ExecutionQuery | undefined,
  { runOffset, runPageSize }: DashboardSelection,
  onChange: ChangeSelection,
) {
  const api = useApi(executionsApiRef);
  const [remote, setRemote] = useState<{ first: RunPage; data: RunPage }>();
  const [error, setError] = useState<LoadError>();
  const [attempt, setAttempt] = useState(0);
  const cursors = useRef(new Map<number, string>());
  const limit = first?.page.limit ?? 100;
  const pageSizeOptions = runPageSizes.filter(size => size <= limit);
  const pageSize = pageSizeOptions.includes(runPageSize)
    ? runPageSize
    : pageSizeOptions[0] ?? limit;

  // A filter change resets the URL before the matching rows arrive.
  const [previousOffset, setPreviousOffset] = useState(runOffset);
  useLayoutEffect(() => {
    if (query) setPreviousOffset(runOffset);
  }, [query, runOffset]);
  const requested = query ? runOffset : previousOffset;
  const target = first && requested < first.page.total ? requested : 0;
  const batchStart = Math.floor(target / limit) * limit;
  const data =
    batchStart > 0 && remote && remote.first === first ? remote.data : first;
  const page = data?.page;
  const needsBatch = Boolean(page && page.offset !== batchStart);
  const loading = Boolean(query && needsBatch && !error);

  useEffect(() => {
    cursors.current.clear();
    if (first?.page.nextCursor)
      cursors.current.set(first.page.limit, first.page.nextCursor);
  }, [first]);

  useEffect(() => {
    setError(undefined);
    if (!query || !first || !needsBatch) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    // Back and shared links only carry the offset. Reuse a cursor when available.
    const cursor = cursors.current.get(batchStart);
    const pageQuery = cursor
      ? { ...query, cursor }
      : { ...query, offset: batchStart };
    const request =
      cursor && api.getExecutionPage
        ? api.getExecutionPage(pageQuery, signal)
        : api.getAnalytics(pageQuery, signal);
    request
      .then(({ items, page: metadata }) => {
        if (signal.aborted) return;
        if (metadata.nextCursor)
          cursors.current.set(metadata.offset + metadata.limit, metadata.nextCursor);
        setRemote({ first, data: { items, page: metadata } });
      })
      .catch(cause => {
        if (!signal.aborted) setError(getLoadError(cause, 'pagination'));
      });
    return () => controller.abort();
  }, [api, first, query, batchStart, needsBatch, attempt]);

  const base = page?.offset ?? 0;
  const length = data?.items.length ?? 0;
  const index = Math.max(0, Math.min(target - base, length - 1));
  const offset = Math.floor(index / pageSize) * pageSize;
  // A batch of 50 ends with a short page when showing 20 runs at a time.
  const previousSize = offset === 0 ? limit % pageSize || pageSize : pageSize;
  const rows = useMemo(
    () => data?.items.slice(offset, offset + pageSize) ?? [],
    [data, offset, pageSize],
  );
  const start = base + offset;
  const canMove = Boolean(query && !loading && error?.target !== 'analytics');
  const hasNext = offset + pageSize < length;
  const continuationUnavailable =
    page?.hasMore && (page.continuationUnavailable || !page.nextCursor);

  const pagination: PagePagination = {
    type: 'page',
    pageSize,
    pageSizeOptions,
    showPageSizeOptions: pageSizeOptions.length > 1,
    offset: start,
    totalCount: page?.total,
    getLabel: () =>
      rows.length && page
        ? pageLabel(start, rows.length, page.total)
        : `0 of ${page?.total ?? 0}`,
    hasNextPage:
      canMove && (hasNext || Boolean(page?.hasMore && !continuationUnavailable)),
    hasPreviousPage: canMove && start > 0,
    onNextPage: () => onChange({ runOffset: start + rows.length }, true),
    onPreviousPage: () =>
      onChange({ runOffset: start - previousSize }, true),
    onPageSizeChange: size => onChange({ runPageSize: size, runOffset: 0 }, true),
  };

  return {
    rows,
    pagination,
    continuationUnavailable,
    loading,
    error,
    retry: () => setAttempt(value => value + 1),
  };
}
