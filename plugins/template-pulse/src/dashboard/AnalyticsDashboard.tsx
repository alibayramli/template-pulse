import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Flex,
  SearchField,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  Tooltip,
  TooltipTrigger,
} from '@backstage/ui';
import { ActivityChart } from './views/ActivityChart';
import { RollupTable, RunsTable } from './views/AnalyticsViews';
import { AnalyticsSkeleton, AnalyticsSummary } from './views/AnalyticsSummary';
import { DashboardFilters } from './filters/DashboardFilters';
import { HistoryCoverage } from './views/HistoryCoverage';
import {
  statusOptions,
  type DashboardSelection,
  type ChangeSelection,
} from './dashboardState';
import { EntityFilterSelect, ResetIcon } from './filters/FilterControls';
import { useExecutionAnalytics } from './hooks/useExecutionAnalytics';
import { useRunPagination } from './hooks/useRunPagination';
import { useUserNames } from './hooks/useUserNames';

const SEARCH_DEBOUNCE_MS = 600;

function RunFilters({
  search,
  status,
  onChange,
}: {
  search: string;
  status: string;
  onChange: ChangeSelection;
}) {
  const [draftSearch, setDraftSearch] = useState(search);
  useEffect(() => setDraftSearch(search), [search]);
  useEffect(() => {
    if (draftSearch === search) return undefined;
    const timer = setTimeout(
      () => onChange({ search: draftSearch }, true),
      SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [draftSearch, search, onChange]);
  const canReset = Boolean(draftSearch || search || status !== 'any');

  return (
    <div className="template-pulse-analytics-execution-filters">
      <SearchField
        label="Search runs"
        placeholder="Template, user or task ID"
        size="small"
        maxLength={200}
        value={draftSearch}
        onChange={setDraftSearch}
      />
      <EntityFilterSelect
        label="Status"
        value={status}
        options={statusOptions}
        onChange={value => onChange({ status: value })}
      />
      <TooltipTrigger delay={200} isDisabled={!canReset}>
        <Button
          size="small"
          variant="tertiary"
          iconStart={<ResetIcon />}
          aria-label="Clear run filters"
          isDisabled={!canReset}
          onPress={() => {
            setDraftSearch('');
            onChange({ search: '', status: 'any' });
          }}
        >
          Reset
        </Button>
        <Tooltip>Clear search and status for this list.</Tooltip>
      </TooltipTrigger>
    </div>
  );
}

export function AnalyticsDashboard({
  selection,
  onChange,
  revision,
  canSearchHistory,
  onRetry,
}: {
  selection: DashboardSelection;
  onChange: ChangeSelection;
  revision: number;
  canSearchHistory: boolean;
  onRetry: () => void;
}) {
  const { scope, status, search, view, sortBy, sortDirection } =
    selection;
  const {
    result,
    runQuery,
    facets,
    searchFacets,
    error: analyticsError,
    loading,
    updatingExecutions,
    showLoadingIndicator,
  } = useExecutionAnalytics(selection, revision);
  const runs = useRunPagination(
    result,
    loading || analyticsError ? undefined : runQuery,
  );
  const { userRefs, userNames } = useUserNames(
    selection.user,
    facets.users,
    view === 'users' ? result?.users : undefined,
    view === 'runs' ? runs.rows : undefined,
    revision,
  );
  const error = analyticsError ?? (view === 'runs' ? runs.error : undefined);
  const showRuns = error?.target !== 'executions';
  const hasExecutionFilters = Boolean(search || status !== 'any');
  const metrics = result?.summary;
  const updateMessage = showLoadingIndicator
    ? `Updating ${
        updatingExecutions ? 'runs' : 'analytics'
      }… Previous results shown.`
    : 'Previous results shown.';
  return (
    <Flex direction="column" gap="3">
      <DashboardFilters
        key={revision}
        selection={selection}
        onChange={onChange}
        canSearchHistory={canSearchHistory}
        facets={facets}
        searchFacets={searchFacets}
        userRefs={userRefs}
        userNames={userNames}
      />
      {error && (
        <Flex direction="column" gap="2">
          <Alert
            status="danger"
            title={error.title}
            description={error.description}
          />
          {error.retryable && (
            <Button
              variant="secondary"
              isDisabled={loading || runs.loading}
              onPress={error.target === 'pagination' ? runs.retry : onRetry}
            >
              {error.target === 'pagination'
                ? 'Retry loading runs'
                : 'Reload this view'}
            </Button>
          )}
        </Flex>
      )}
      {loading && !updatingExecutions && (
        <div
          className="template-pulse-analytics-loading-status"
          role="status"
          aria-atomic="true"
        >
          {showLoadingIndicator && result && (
            <span className="template-pulse-analytics-spinner" aria-hidden="true" />
          )}
          <Text variant="body-small" color="secondary">
            {result ? updateMessage : 'Loading Template Pulse…'}
          </Text>
        </div>
      )}
      {loading && !result && <AnalyticsSkeleton />}
      {result && metrics && (
        <Flex
          className="template-pulse-analytics-results"
          direction="column"
          gap="3"
          aria-busy={loading && !updatingExecutions}
          data-updating={
            (showLoadingIndicator && !updatingExecutions) || undefined
          }
        >
          <HistoryCoverage window={result.window} />
          <AnalyticsSummary metrics={metrics} />
          {metrics.total === 0 && (
            <Alert
              status="info"
              title="No runs match this selection"
              description="Choose a wider date range or reset filters."
            />
          )}
          <Tabs
            selectedKey={view}
            onSelectionChange={key =>
              onChange({ view: String(key) as DashboardSelection['view'] })
            }
          >
            <TabList aria-label="Analytics breakdown">
              <Tab id="templates">Template health</Tab>
              {scope === 'all' && <Tab id="users">User adoption</Tab>}
              <Tab id="runs">Runs</Tab>
            </TabList>
            <TabPanel id="templates">
              <Flex direction="column" gap="2" pt="2">
                {result.rollupsTruncated?.templates && (
                  <Text variant="body-small" color="secondary" role="status">
                    Showing the most used templates. Search the template filter to find others. Summary totals include all matching runs.
                  </Text>
                )}
                <RollupTable
                  rows={result.templates}
                  isStale={loading && !updatingExecutions}
                  kind="template"
                  onSelect={id =>
                    onChange({
                      template: id,
                      view: 'runs',
                      search: '',
                      status: 'any',
                    })
                  }
                />
              </Flex>
            </TabPanel>
            {scope === 'all' && (
              <TabPanel id="users">
                <Flex direction="column" gap="2" pt="2">
                  {result.rollupsTruncated?.users && (
                    <Text variant="body-small" color="secondary" role="status">
                      Showing the most active users. Search the user filter to find others. Summary totals include all matching runs.
                    </Text>
                  )}
                  <RollupTable
                    rows={result.users}
                    isStale={loading && !updatingExecutions}
                    kind="user"
                    userNames={userNames}
                    onSelect={id =>
                      onChange({
                        user: id,
                        view: 'runs',
                        search: '',
                        status: 'any',
                      })
                    }
                  />
                </Flex>
              </TabPanel>
            )}
            <TabPanel id="runs">
              <Flex direction="column" gap="2" pt="2">
                <section
                  className="template-pulse-analytics-execution-panel"
                  aria-label="Run filters"
                >
                  <RunFilters
                    search={search}
                    status={status}
                    onChange={onChange}
                  />
                  <Text
                    className="template-pulse-analytics-matching-count"
                    variant="body-small"
                    color="secondary"
                    role="status"
                    aria-atomic="true"
                    aria-busy={loading || runs.loading}
                    data-updating={
                      showLoadingIndicator || runs.loading || undefined
                    }
                  >
                    {showRuns &&
                      (hasExecutionFilters ? (
                        <>
                          <strong>{result.page.total}</strong> matching runs
                          <span> · {metrics.total} total</span>
                        </>
                      ) : (
                        <>{result.page.total} runs</>
                      ))}
                    {runs.loading && <span> · Loading runs…</span>}
                    {showLoadingIndicator && updatingExecutions && (
                      <span className="template-pulse-analytics-search-status">
                        <span
                          className="template-pulse-analytics-spinner"
                          aria-hidden="true"
                        />
                        {search ? 'Searching runs…' : 'Updating runs…'}
                      </span>
                    )}
                  </Text>
                </section>
                {metrics.total > 0 &&
                  result.page.total === 0 &&
                  !loading &&
                  showRuns && (
                    <Alert
                      status="info"
                      title="No runs match these filters"
                      description="Choose a wider date range or reset filters."
                    />
                  )}
                {showRuns && (
                  <>
                    <RunsTable
                      rows={runs.rows}
                      pagination={runs.pagination}
                      userNames={userNames}
                      isStale={showLoadingIndicator || runs.loading}
                      sortBy={sortBy}
                      sortDirection={sortDirection}
                      onSortChange={onChange}
                    />
                    {runs.continuationUnavailable && (
                      <Text variant="body-small" color="secondary" role="status">
                        Narrow the run filters to load more results.
                      </Text>
                    )}
                  </>
                )}
              </Flex>
            </TabPanel>
          </Tabs>
          <ActivityChart days={result.activity} allHistory={runQuery?.allTime} />
        </Flex>
      )}
    </Flex>
  );
}
