import { useEffect, useId, useReducer, useRef, useState } from 'react';
import {
  ButtonIcon,
  Select,
  Tooltip,
  TooltipTrigger,
  type SelectSearch,
} from '@backstage/ui';
import type { ExecutionFacetPage } from '@abayramli/backstage-plugin-template-pulse-common';
import { InfoTooltip } from '../../components/InfoTooltip';
import { entityName } from '../views/history';

function ClearIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M6 6l12 12M6 18L18 6" />
    </svg>
  );
}

export function ResetIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4 5v5h5M4 10a8 8 0 1 1 2 8" />
    </svg>
  );
}

type EntityFilterOption = {
  id: string;
  label: string;
  description?: string;
};

export type EntityFilterSearch = (
  query: string,
  signal: AbortSignal,
) => Promise<ExecutionFacetPage>;

const SEARCH_DEBOUNCE_MS = 300;
const retryOption = { id: '__retry__', label: 'Could not load options. Retry' };

function useDropdownSearch(
  loadOptions: EntityFilterSearch | undefined,
  term: string,
  loadOnOpen: boolean,
  hasMore: boolean,
) {
  const [initial, setInitial] = useState<ExecutionFacetPage>();
  const [response, setResponse] = useState<{ query: string; page: ExecutionFacetPage }>();
  const [status, setStatus] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [attempt, retry] = useReducer(n => n + 1, 0);

  // Teams load on first open. Templates and users come with the dashboard.
  const moreAvailable = initial?.hasMore ?? hasMore;
  const needsInitial = loadOnOpen && !initial;
  const query = needsInitial ? '' : term;
  const shouldLoad = needsInitial || (moreAvailable && query !== '');

  useEffect(() => {
    setResponse(undefined);
    if (!loadOptions || !shouldLoad) {
      setStatus('idle');
      return undefined;
    }

    const controller = new AbortController();
    const { signal } = controller;
    setStatus('loading');
    const timer = setTimeout(async () => {
      try {
        const page = await loadOptions(query, signal);
        if (signal.aborted) return;
        if (query) setResponse({ query, page });
        else setInitial(page);
        setStatus('idle');
      } catch {
        if (!signal.aborted) setStatus('failed');
      }
    }, query ? SEARCH_DEBOUNCE_MS : 0);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [loadOptions, query, shouldLoad, attempt]);

  const results = response?.query === term ? response.page : undefined;
  return { initial, results, moreAvailable, status, retry };
}

function toOption({ id, name }: { id: string; name: string }) {
  return { id, label: name === id ? entityName(id) : name, description: id };
}

function matchingOptions(
  options: EntityFilterOption[],
  selected: EntityFilterOption | undefined,
  term: string,
  initial?: ExecutionFacetPage,
  results?: ExecutionFacetPage,
) {
  const words = term.toLowerCase().split(/\s+/);
  const matches = new Map<string, EntityFilterOption>();
  const local = [...options, ...(initial?.items ?? []).map(toOption)];
  for (const option of local) {
    const { id } = option;
    if (term && id === 'any') continue;
    let item = option;
    if (option.label === id) {
      item = selected?.id === id ? selected : { ...option, label: entityName(id) };
    }
    if (term) {
      const text = `${item.label} ${item.description ?? ''} ${id}`.toLowerCase();
      if (!words.every(word => text.includes(word))) continue;
    }
    matches.set(id, item);
  }
  for (const item of results?.items ?? []) {
    if (!matches.has(item.id)) matches.set(item.id, toOption(item));
  }
  return [...matches.values()];
}

export function EntityFilterSelect({
  label,
  labelHelp,
  value,
  options,
  onChange,
  loadOptions,
  loadOnOpen = false,
  hasMore = false,
}: {
  label: string;
  labelHelp?: string;
  value: string;
  options: EntityFilterOption[];
  onChange: (value: string) => void;
  loadOptions?: EntityFilterSearch;
  loadOnOpen?: boolean;
  hasMore?: boolean;
}) {
  const labelId = useId();
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const [selectedOption, setSelectedOption] = useState<EntityFilterOption>();
  const retrying = useRef(false);
  const term = search.trim();
  const { initial, results, moreAvailable, status, retry } = useDropdownSearch(
    open ? loadOptions : undefined, term, loadOnOpen, hasMore,
  );
  // A restored team can be outside the first page of the catalog dropdown.
  useEffect(() => {
    if (!loadOnOpen || !loadOptions || value === 'any' || selectedOption?.id === value)
      return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    loadOptions(entityName(value), signal)
      .then(page => {
        const match = page.items.find(item => item.id === value);
        if (match && !signal.aborted) setSelectedOption(toOption(match));
      })
      .catch(() => {
        // Keep the team reference when the catalog is unavailable.
      });
    return () => controller.abort();
  }, [loadOnOpen, loadOptions, value, selectedOption?.id]);

  const visibleOptions = matchingOptions(options, selectedOption, term, initial, results);
  if (status === 'failed') visibleOptions.push(retryOption);
  let optionsHint: string | undefined;
  if (status === 'idle') {
    if (term && results?.hasMore) optionsHint = 'Refine your search';
    else if (!term && moreAvailable) optionsHint = 'Type to find more options';
  }
  let searchConfig: SelectSearch<EntityFilterOption> | undefined;
  if (loadOptions || options.length > 10) {
    searchConfig = {
      mode: 'server',
      inputValue: search,
      onInputChange: input => setSearch(input.slice(0, 200)),
      placeholder: `Search ${label.toLowerCase()}s…`,
    };
  }
  return (
    <div
      className="template-pulse-analytics-clearable-select"
      data-active={value !== 'any' || undefined}
    >
      {labelHelp && (
        <div className="template-pulse-analytics-select-label">
          <span id={labelId}>{label}</span>
          <InfoTooltip
            label={`About ${label.toLowerCase()} filter`}
            text={labelHelp}
          />
        </div>
      )}
      <Select
        label={labelHelp ? undefined : label}
        aria-labelledby={labelHelp ? labelId : undefined}
        size="small"
        selectionMode="single"
        value={value}
        isOpen={open}
        onOpenChange={isOpen => {
          if (retrying.current) {
            retrying.current = false;
            return;
          }
          setOpen(isOpen);
          if (!isOpen) setSearch('');
        }}
        options={
          optionsHint
            ? [{ title: optionsHint, options: visibleOptions }]
            : visibleOptions
        }
        loading={
          loadOptions ? { state: status === 'loading' ? 'filtering' : 'idle' } : undefined
        }
        search={searchConfig}
        onChange={key => {
          const next = String(key ?? 'any');
          if (next === retryOption.id) {
            retrying.current = true;
            retry();
            return;
          }
          if (loadOptions)
            setSelectedOption(visibleOptions.find(item => item.id === next));
          onChange(next);
        }}
      />
      {value !== 'any' && (
        <TooltipTrigger delay={200}>
          <ButtonIcon
            className="template-pulse-analytics-select-clear"
            aria-label={`Clear ${label.toLowerCase()} filter`}
            variant="tertiary"
            size="small"
            icon={<ClearIcon />}
            onPress={() => onChange('any')}
          />
          <Tooltip>Clear {label.toLowerCase()} filter</Tooltip>
        </TooltipTrigger>
      )}
    </div>
  );
}
