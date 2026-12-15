import type {
  HttpAuthService,
  PermissionsService,
} from '@backstage/backend-plugin-api';
import { InputError, NotAllowedError } from '@backstage/errors';
import { taskReadPermission } from '@backstage/plugin-scaffolder-common/alpha';
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import {
  authorizeHistoryRequest,
  historyRoutes,
  withHistoryDeadline,
  type TeamMembersClient,
} from '@abayramli/backstage-plugin-template-pulse-node';
import Router from 'express-promise-router';
import type { DatabaseHistoryStore } from './history/historyStore';
import { FILTER_OPTION_LIMIT } from './history/historySql';

export function createRouter(options: {
  httpAuth: HttpAuthService;
  permissions: PermissionsService;
  historyStore: DatabaseHistoryStore;
  teams: Pick<TeamMembersClient, 'getMembers' | 'searchUserNames'>;
}) {
  const { httpAuth, permissions, historyStore } = options;
  const router = Router();
  router.get('/modules/template-pulse/capabilities', async (req, res) => {
    await httpAuth.credentials(req, { allow: ['service'] });
    res.setHeader('Cache-Control', 'no-store');
    res.status(204).end();
  });

  for (const [path, method] of historyRoutes) {
    router.get(`/modules/template-pulse${path}`, async (req, res) => {
      const limit = req.query.limit ?? '200';
      if (
        typeof limit !== 'string' ||
        !/^\d+$/.test(limit) ||
        Number(limit) < 1 ||
        Number(limit) > 1000
      )
        throw new InputError('limit must be an integer between 1 and 1000');

      // The module also enforces analytics permissions when called directly.
      const request = await authorizeHistoryRequest(req, method, options);
      const { query, credentials } = request;
      const [decision] = await permissions.authorizeConditional(
        [{ permission: taskReadPermission }],
        { credentials },
      );
      if (!decision || decision.result === AuthorizeResult.DENY)
        throw new NotAllowedError('Scaffolder task access denied');

      const result = await withHistoryDeadline(
        req, res, 15_000,
        'History analytics exceeded their time limit. Narrow the date range or filters and try again.',
        async signal => {
          const teamMembers = query.teamRef
            ? await options.teams.getMembers(query.teamRef, credentials, signal)
            : undefined;
          const historyQuery = teamMembers ? { ...query, teamMembers } : query;
          const caller = credentials.principal.userEntityRef;
          if (request.method === 'searchFacets') {
            // Keep reference search available if the catalog is offline.
            const { facet: filter, search } = request;
            const userNames = filter === 'user' && search
              ? await options.teams.searchUserNames(search, credentials, FILTER_OPTION_LIMIT, signal)
                  .catch(() => {
                    signal.throwIfAborted();
                    return undefined;
                  })
              : undefined;
            return historyStore.searchFilterOptions(
              historyQuery, caller, decision, { filter, search, userNames }, signal,
            );
          }
          return historyStore[request.method](
            historyQuery, caller, decision, Number(limit), signal,
          );
        },
      );
      res.setHeader('Cache-Control', 'no-store');
      res.json(result);
    });
  }
  return router;
}
