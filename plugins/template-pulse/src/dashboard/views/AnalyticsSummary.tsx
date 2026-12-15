import { Card, CardBody, Flex, Skeleton, Text } from '@backstage/ui';
import type { ExecutionMetrics } from '@abayramli/backstage-plugin-template-pulse-common';
import { formatCount, formatDuration, formatRate, runCount } from './history';
import { InfoTooltip } from '../../components/InfoTooltip';

export function AnalyticsSkeleton({ personal }: { personal: boolean }) {
  return (
    <Flex
      className="template-pulse-analytics-skeleton"
      direction="column"
      gap="3"
      aria-hidden="true"
    >
      <div className="template-pulse-analytics-metrics">
        {Array.from({ length: personal ? 3 : 4 }, (_, index) => (
          <Card className="template-pulse-analytics-metric" key={index}>
            <CardBody>
              <Skeleton width="55%" height={24} />
              <Skeleton width="40%" height={36} />
              <Skeleton width="85%" height={20} />
            </CardBody>
          </Card>
        ))}
      </div>
      <Card>
        <CardBody>
          <Flex direction="column" gap="3">
            <Skeleton width="45%" height={24} />
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} width="100%" height={32} />
            ))}
          </Flex>
        </CardBody>
      </Card>
      <Card className="template-pulse-analytics-activity">
        <CardBody>
          <Flex direction="column" gap="2">
            <Skeleton width="25%" height={24} />
            <Skeleton width="100%" height={124} />
            <Skeleton width="60%" height={20} />
          </Flex>
        </CardBody>
      </Card>
    </Flex>
  );
}

function Metric({
  label,
  value,
  hint,
  explanation,
}: {
  label: string;
  value: string;
  hint?: string;
  explanation: string;
}) {
  return (
    <Card className="template-pulse-analytics-metric">
      <CardBody>
        <div className="template-pulse-analytics-metric-label">
          <span>{label}</span>
          <InfoTooltip label={`About ${label}`} text={explanation} />
        </div>
        <Text className="template-pulse-analytics-metric-value" weight="bold">
          {value}
        </Text>
        {hint && (
          <Text variant="body-small" color="secondary">
            {hint}
          </Text>
        )}
      </CardBody>
    </Card>
  );
}

export function AnalyticsSummary({
  metrics,
  personal,
}: {
  metrics: ExecutionMetrics;
  personal: boolean;
}) {
  const templates = `${formatCount(metrics.templates)} ${metrics.templates === 1 ? 'template' : 'templates'}`;
  return (
    <div className="template-pulse-analytics-metrics">
      <Metric
        label="Runs"
        value={formatCount(metrics.total)}
        hint={`${templates} · ${formatCount(metrics.active)} active · ${formatCount(metrics.cancelled)} cancelled`}
        explanation="All runs for the selected dates, templates and users."
      />
      {!personal && (
        <Metric
          label="Template users"
          value={formatCount(metrics.users)}
          explanation="Number of users who ran these templates."
        />
      )}
      <Metric
        label="Success rate"
        value={formatRate(metrics.successRate)}
        hint={`${formatCount(metrics.completed)} completed · ${formatCount(metrics.failed)} failed`}
        explanation="Successful runs out of completed and failed runs."
      />
      <Metric
        label="Average successful run time"
        value={formatDuration(metrics.averageMs)}
        hint={`P95 ${formatDuration(metrics.p95Ms)} · ${runCount(metrics.timedCompleted)} with timing data`}
        explanation="Includes waiting time. P95: 95% of measured successful runs finished within this time. — means no timing data."
      />
    </div>
  );
}
