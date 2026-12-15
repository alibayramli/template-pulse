import { Alert } from '@backstage/ui';
import { runCount } from './history';
import type { ExecutionAnalytics } from '@abayramli/backstage-plugin-template-pulse-common';

export function HistoryCoverage({
  window,
}: {
  window: ExecutionAnalytics['window'];
}) {
  if (!window.truncated) return null;

  return (
    <Alert
      status="warning"
      title="Older runs are excluded"
      description={`History is limited to the latest ${runCount(window.limit)}. Totals and rates may be incomplete. Ask your administrator to enable full history.`}
    />
  );
}
