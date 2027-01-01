import { useEffect, useState } from 'react';
import { Button, SearchField, Tooltip, TooltipTrigger } from '@backstage/ui';
import { statusOptions, type ChangeSelection } from '../dashboardState';
import { EntityFilterSelect, ResetIcon } from './FilterControls';

const SEARCH_DEBOUNCE_MS = 600;

export function RunFilters({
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
