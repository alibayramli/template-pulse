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

type RunPage = Pick<ExecutionAnalytics, 'items' | 'page'>;
type Direction = 'next' | 'previous';
type Cursor = { value: string; previous?: Cursor };

export function useRunPagination(first?: RunPage, query?: ExecutionQuery) {
  const api = useApi(executionsApiRef);
  const [preferredSize, setPreferredSize] = useState(20);
  const [offset, setOffset] = useState(0);
  const [remote, setRemote] = useState<{ data: RunPage; cursor: Cursor }>();
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<{
    error: LoadError;
    direction: Direction;
  }>();
  const request = useRef<AbortController>();

  useLayoutEffect(() => {
    setOffset(0);
    setRemote(undefined);
  }, [first]);
  useEffect(() => {
    setLoading(false);
    setFailure(undefined);
    return () => request.current?.abort();
  }, [api, first, query]);

  const data = remote?.data ?? first;
  const page = data?.page;
  const limit = first?.page.limit ?? 100;
  const pageSizeOptions = [20, 50, 100].filter(size => size <= limit);
  const pageSize = pageSizeOptions.includes(preferredSize)
    ? preferredSize
    : pageSizeOptions[0] ?? limit;
  const rows = useMemo(
    () => data?.items.slice(offset, offset + pageSize) ?? [],
    [data, offset, pageSize],
  );
  const start = (page?.offset ?? 0) + offset;
  const canMove = Boolean(
    query && !loading && failure?.error.target !== 'analytics',
  );
  const hasNext = offset + pageSize < (data?.items.length ?? 0);
  const continuationUnavailable =
    page?.hasMore && (page.continuationUnavailable || !page.nextCursor);

  async function move(direction: Direction) {
    if (!canMove || !first || !query || !page) return;
    setFailure(undefined);
    const next = direction === 'next';
    if (next ? hasNext : offset > 0) {
      setOffset(offset + (next ? pageSize : -pageSize));
      return;
    }

    // The backend issues forward-only cursors. Keep the tokens for going back,
    // but retain only the initial response and the current batch of rows.
    let cursor = remote?.cursor.previous;
    if (next) {
      if (!page.nextCursor || continuationUnavailable) return;
      cursor = { value: page.nextCursor, previous: remote?.cursor };
    }
    const lastOffset = (batch: RunPage) =>
      Math.max(0, Math.floor((batch.items.length - 1) / pageSize) * pageSize);
    if (!cursor) {
      setRemote(undefined);
      setOffset(lastOffset(first));
      return;
    }
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    try {
      const pageQuery = { ...query, cursor: cursor.value };
      const { items, page: metadata } = api.getExecutionPage
        ? await api.getExecutionPage(pageQuery, controller.signal)
        : await api.getAnalytics(pageQuery, controller.signal);
      if (controller.signal.aborted) return;
      const batch = { items, page: metadata };
      setRemote({ data: batch, cursor });
      setOffset(next ? 0 : lastOffset(batch));
    } catch (cause) {
      if (!controller.signal.aborted)
        setFailure({ error: getLoadError(cause, 'pagination'), direction });
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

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
    hasPreviousPage: canMove && (offset > 0 || Boolean(remote)),
    onNextPage: () => move('next'),
    onPreviousPage: () => move('previous'),
    onPageSizeChange: size => {
      request.current?.abort();
      setLoading(false);
      setFailure(undefined);
      setRemote(undefined);
      setOffset(0);
      setPreferredSize(size);
    },
  };

  return {
    rows,
    pagination,
    continuationUnavailable,
    loading,
    error: failure?.error,
    retry: () => failure && move(failure.direction),
  };
}
