import type { IncomingMessage, ServerResponse } from 'node:http';
import type { HttpAuthService, PermissionsService } from '@backstage/backend-plugin-api';
import { ServiceUnavailableError } from '@backstage/errors';
import {
  authorizeExecutionQuery,
  parseExecutionFacetQuery,
  parseExecutionQuery,
} from './query';

export const historyRoutes = [
  ['/analytics', 'search'],
  ['/analytics/page', 'searchPage'],
  ['/executions', 'searchExecutions'],
  ['/facets', 'searchFacets'],
] as const;

export async function authorizeHistoryRequest(
  req: Parameters<HttpAuthService['credentials']>[0],
  method: (typeof historyRoutes)[number][1],
  { httpAuth, permissions }: { httpAuth: HttpAuthService; permissions: PermissionsService },
) {
  const request = method === 'searchFacets'
    ? { method, ...parseExecutionFacetQuery(req.query) }
    : { method, query: parseExecutionQuery(req.query) };
  const credentials = await httpAuth.credentials(req, { allow: ['user'] });
  await authorizeExecutionQuery({ query: request.query, credentials, permissions });
  return { ...request, credentials };
}

export async function withHistoryDeadline<T>(
  req: IncomingMessage,
  res: ServerResponse,
  timeoutMs: number,
  timeoutMessage: string,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new ServiceUnavailableError(timeoutMessage));
  }, timeoutMs);
  timer.unref();
  const onClose = () => {
    if (!res.writableEnded)
      controller.abort(new ServiceUnavailableError('Analytics request cancelled'));
  };
  const onRequestClose = () => {
    if (!req.complete) onClose();
  };
  req.once('close', onRequestClose);
  res.once('close', onClose);
  try {
    const result = await operation(controller.signal);
    controller.signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
    req.removeListener('close', onRequestClose);
    res.removeListener('close', onClose);
    controller.abort();
  }
}
