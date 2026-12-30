import { useCallback, useEffect, useRef, useState } from 'react';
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
import { SummaryTable, RunsTable } from './views/AnalyticsViews';
import { AnalyticsSkeleton, AnalyticsSummary } from './views/AnalyticsSummary';
import { DashboardFilters } from './filters/DashboardFilters';
import { HistoryCoverage } from './views/HistoryCoverage';
import { formatCount, runCount } from './views/history';
import {
  statusOptions,
  type DashboardSelection,
  type ChangeSelection,
} from './dashboardState';
import { EntityFilterSelect, ResetIcon } from './filters/FilterControls';
import { useExecutionAnalytics } from './hooks/useExecutionAnalytics';
import { useRunPagination } from './hooks/useRunPagination';
import { useDashboardRows } from './hooks/useDashboardRows';

const SEARCH_DEBOUNCE_MS = 600;
const LOADING_INDICATOR_DELAY_MS = 200;

function useLoadingIndicator(busy: boolean) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!busy) {
      setVisible(false);
      return undefined;
    }
    const timer = setTimeout(() => setVisible(true), LOADING_INDICATOR_DELAY_MS);
    return () => clearTimeout(timer);
  }, [busy]);
  return busy && visible;
}

function RunFilters({
  search,
  status,
  onChange,
  onDraftChange,
}: {
  search: string;
  status: string;
  onChange: ChangeSelection;
  onDraftChange: (draft?: string) => void;
}) {
  const [draftSearch, setDraftSearch] = useState(search);
  useEffect(() => setDraftSearch(search), [search]);
  useEffect(() => {
    if (draftSearch === search) return undefined;
    if (draftSearch.trim() !== search.trim()) onDraftChange(draftSearch);
    const timer = setTimeout(
      () => onChange({ search: draftSearch }, true),
      SEARCH_DEBOUNCE_MS,
    );
    return () => {
      clearTimeout(timer);
      onDraftChange(undefined);
    };
  }, [draftSearch, search, onChange, onDraftChange]);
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
          Clear run filters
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
  // Keep the draft available to tab navigation without rendering the table on every key.
  const draftSearch = useRef<string>();
  const [searchPending, setSearchPending] = useState(false);
  const onDraftChange = useCallback((draft?: string) => {
    draftSearch.current = draft;
    setSearchPending(draft !== undefined);
  }, []);
  const {
    result,
    runQuery,
    filterOptions,
    loadTemplates,
    loadUsers,
    error: analyticsError,
    loading,
    updatingExecutions,
  } = useExecutionAnalytics(selection, revision);
  const updatingAnalytics = loading && !updatingExecutions;
  const runsPending = searchPending || loading;
  const showLoadingIndicator = useLoadingIndicator(runsPending);
  const runs = useRunPagination(
    result,
    runsPending || analyticsError ? undefined : runQuery,
    selection,
    onChange,
  );
  const { userRefs, userNames, summaryPage } = useDashboardRows(
    selection,
    result,
    filterOptions.users,
    runs.rows,
    revision,
  );
  const showRuns = analyticsError?.target !== 'executions';
  const hasExecutionFilters = Boolean(search || status !== 'any');
  const metrics = result?.summary;
  const updateMessage = showLoadingIndicator
    ? 'Updating analytics… Previous results shown.'
    : 'Previous results shown.';
  function summaryPanel(kind: 'template' | 'user') {
    if (!result) return null;
    const list = kind === 'template' ? 'templates' : 'users';
    return (
      <TabPanel id={list}>
        <Flex direction="column" gap="2" pt="2">
          {result.rollupsTruncated?.[list] && (
            <Text variant="body-small" color="secondary" role="status">
              Showing the {kind === 'template' ? 'most used templates' : 'most active users'}.
              Search the {kind} filter to find others. Summary totals include all matching runs.
            </Text>
          )}
          <SummaryTable
            kind={kind}
            {...summaryPage}
            personal={scope === 'mine'}
            isStale={updatingAnalytics}
            selection={selection.table}
            onChange={table => onChange({ table }, true)}
            onSelect={id =>
              onChange({ [kind]: id, view: 'runs', search: '', status: 'any' })
            }
          />
        </Flex>
      </TabPanel>
    );
  }

  return (
    <Flex direction="column" gap="3">
      <DashboardFilters
        key={revision}
        selection={selection}
        onChange={onChange}
        canSearchHistory={canSearchHistory}
        filterOptions={filterOptions}
        loadTemplates={loadTemplates}
        loadUsers={loadUsers}
        userRefs={userRefs}
        userNames={userNames}
      />
      {analyticsError && (
        <Flex direction="column" gap="2">
          <Alert
            status="danger"
            title={analyticsError.title}
            description={analyticsError.description}
          />
          {analyticsError.retryable && (
            <Button
              variant="secondary"
              isDisabled={loading || runs.loading}
              onPress={onRetry}
            >
              Reload this view
            </Button>
          )}
        </Flex>
      )}
      {updatingAnalytics && (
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
      {loading && !result && <AnalyticsSkeleton personal={scope === 'mine'} />}
      {result && <HistoryCoverage window={result.window} />}
      {metrics?.total === 0 && !loading && (
        <Alert
          status="info"
          title="No runs match this selection"
          description="Choose a wider date range or reset filters."
        />
      )}
      {result && metrics && metrics.total > 0 && (
        <Flex
          className="template-pulse-analytics-results"
          direction="column"
          gap="3"
          aria-busy={updatingAnalytics}
          data-updating={
            (showLoadingIndicator && updatingAnalytics) || undefined
          }
        >
          <AnalyticsSummary metrics={metrics} personal={scope === 'mine'} />
          <Tabs
            selectedKey={view}
            onSelectionChange={key =>
              onChange({
                view: String(key) as DashboardSelection['view'],
                ...(draftSearch.current !== undefined && { search: draftSearch.current }),
              })
            }
          >
            <TabList aria-label="Analytics breakdown">
              <Tab id="templates">Template health</Tab>
              {scope === 'all' && <Tab id="users">User adoption</Tab>}
              <Tab id="runs">Runs</Tab>
            </TabList>
            {summaryPanel('template')}
            {scope === 'all' && summaryPanel('user')}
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
                    onDraftChange={onDraftChange}
                  />
                  <Text
                    className="template-pulse-analytics-matching-count"
                    variant="body-small"
                    color="secondary"
                    role="status"
                    aria-atomic="true"
                    aria-busy={runsPending || runs.loading}
                    data-updating={
                      showLoadingIndicator || runs.loading || undefined
                    }
                  >
                    {showRuns &&
                      result.page.total > 0 &&
                      (hasExecutionFilters ? (
                        <>
                          <strong>{formatCount(result.page.total)}</strong> matching{' '}
                          {result.page.total === 1 ? 'run' : 'runs'}
                          <span> · {formatCount(metrics.total)} total</span>
                        </>
                      ) : (
                        runCount(result.page.total)
                      ))}
                    {runs.loading && <span> · Loading runs…</span>}
                    {showLoadingIndicator && !updatingAnalytics && (
                      <span className="template-pulse-analytics-search-status">
                        <span
                          className="template-pulse-analytics-spinner"
                          aria-hidden="true"
                        />
                        {searchPending || search ? 'Searching runs…' : 'Updating runs…'}
                      </span>
                    )}
                  </Text>
                </section>
                {result.page.total === 0 &&
                  !runsPending &&
                  showRuns && (
                    <Alert
                      status="info"
                      title="No runs match these filters"
                      description="Try another search or clear the run filters."
                    />
                  )}
                {showRuns && result.page.total > 0 && (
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
                    {runs.error && (
                      <Flex direction="column" gap="2">
                        <Alert
                          status="danger"
                          title={runs.error.title}
                          description={runs.error.description}
                        />
                        {runs.error.retryable && (
                          <Button
                            variant="secondary"
                            onPress={runs.error.target === 'pagination' ? runs.retry : onRetry}
                          >
                            {runs.error.target === 'pagination' ? 'Retry loading runs' : 'Reload this view'}
                          </Button>
                        )}
                      </Flex>
                    )}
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
