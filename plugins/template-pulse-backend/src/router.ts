import type {
  HttpAuthService,
  PermissionsService,
} from '@backstage/backend-plugin-api';
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import { InputError, ServiceUnavailableError } from '@backstage/errors';
import type { Request, Response } from 'express';
import Router from 'express-promise-router';
import {
  executionsReadAllPermission,
  executionsReadPermission,
} from '@abayramli/backstage-plugin-template-pulse-common';
import {
  authorizeHistoryRequest,
  historyRoutes,
  withHistoryDeadline,
  type ExecutionHistory,
} from '@abayramli/backstage-plugin-template-pulse-node';
import { withAbort } from './withAbort';

type Options = {
  httpAuth: HttpAuthService;
  permissions: PermissionsService;
  maxTasks: number;
  history: ExecutionHistory;
  fallbackHistory?: ExecutionHistory;
};

export function createRouter({ httpAuth, permissions, maxTasks, history, fallbackHistory }: Options) {
  const router = Router();
  let activeAnalyticsRequests = 0;

  async function resolveHistory(): Promise<ExecutionHistory> {
    if (fallbackHistory && !(await history.canSearchHistory?.()))
      return fallbackHistory;
    return history;
  }

  async function runAnalytics<T>(
    req: Request,
    res: Response,
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (activeAnalyticsRequests >= 4) {
      res.setHeader('Retry-After', '2');
      throw new ServiceUnavailableError(
        'Template Pulse analytics is busy. Try again shortly.',
      );
    }
    activeAnalyticsRequests++;
    try {
      return await withHistoryDeadline(
        req, res, 30_000,
        'Template Pulse analytics timed out. Narrow the filters and try again.',
        signal => withAbort(operation(signal), signal),
      );
    } finally {
      activeAnalyticsRequests--;
    }
  }

  router.get('/permissions', async (req, res) => {
    const credentials = await httpAuth.credentials(req, { allow: ['user'] });
    const [own, all] = await permissions.authorize(
      [
        { permission: executionsReadPermission },
        { permission: executionsReadAllPermission },
      ],
      { credentials },
    );
    const canReadOwn = own?.result === AuthorizeResult.ALLOW;
    const canReadAll = all?.result === AuthorizeResult.ALLOW;
    const canSearchHistory =
      (canReadOwn || canReadAll) &&
      (await history.canSearchHistory?.().catch(() => false)) === true;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ canSearchHistory, canReadOwn, canReadAll });
  });

  for (const [path, method] of historyRoutes) {
    router.get(path, async (req, res) => {
      const request = await authorizeHistoryRequest(req, method, { httpAuth, permissions });
      const { query, credentials } = request;
      if (method === 'searchPage' && !query.cursor)
        throw new InputError('A history cursor is required.');
      if (method === 'searchExecutions' && (query.cursor || query.offset))
        throw new InputError('Run search starts on the first page.');

      const result = await runAnalytics(req, res, async signal => {
        const source = await resolveHistory();
        switch (request.method) {
          case 'searchFacets':
            if (!source.searchFacets)
              throw new InputError('Filter search requires the database history source.');
            return source.searchFacets(query, credentials, request.facet, request.search, signal);
          case 'searchPage':
            if (!source.searchPage)
              throw new InputError('Pagination requires the database history source.');
            return source.searchPage(query, credentials, maxTasks, signal);
          case 'searchExecutions': {
            const search = source.searchExecutions ?? source.search;
            const { items, page } = await search.call(source, query, credentials, maxTasks, signal);
            return { items, page };
          }
          default:
            return source.search(query, credentials, maxTasks, signal);
        }
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json(result);
    });
  }

  return router;
}
