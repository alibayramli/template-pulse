import { createApiRef } from '@backstage/frontend-plugin-api';
import type { DiscoveryApi, FetchApi } from '@backstage/frontend-plugin-api';
import { ResponseError } from '@backstage/errors';
import { CatalogClient } from '@backstage/catalog-client';
import {
  stringifyEntityRef,
  type Entity,
  type GroupEntity,
  type UserEntity,
} from '@backstage/catalog-model';
import type {
  ExecutionAccess,
  ExecutionAnalytics,
  ExecutionFacet,
  ExecutionFacetPage,
  ExecutionQuery,
} from '@abayramli/backstage-plugin-template-pulse-common';

/** @public */
export interface ExecutionsApi {
  getAccess(signal?: AbortSignal): Promise<ExecutionAccess>;
  getAnalytics(
    query: ExecutionQuery,
    signal?: AbortSignal,
  ): Promise<ExecutionAnalytics>;
  getExecutions?(
    query: ExecutionQuery,
    signal?: AbortSignal,
  ): Promise<Pick<ExecutionAnalytics, 'items' | 'page'>>;
  getExecutionPage?(
    query: ExecutionQuery,
    signal?: AbortSignal,
  ): Promise<Pick<ExecutionAnalytics, 'items' | 'page'>>;
  getFacets?(
    query: ExecutionQuery,
    facet: ExecutionFacet,
    search: string,
    signal?: AbortSignal,
  ): Promise<ExecutionFacetPage>;
  /** Optional catalog labels; retained users without catalog entries keep their references. */
  getUserNames?(
    refs: string[],
    signal?: AbortSignal,
  ): Promise<Record<string, string>>;
  getTeams?(signal?: AbortSignal): Promise<{ id: string; name: string }[]>;
  searchTeams?(search: string, signal?: AbortSignal): Promise<ExecutionFacetPage>;
}

/** @public */
export const executionsApiRef = createApiRef<ExecutionsApi>().with({
  id: 'plugin.template-pulse.api',
});

function queryParams(query: ExecutionQuery, initial?: Record<string, string>) {
  const params = new URLSearchParams(initial);
  for (const [key, value] of Object.entries(query))
    if (value !== undefined && value !== '' && value !== false)
      params.set(key, String(value));
  return params;
}

const teamFields = [
  'metadata.name',
  'metadata.namespace',
  'metadata.title',
  'spec.profile.displayName',
];

function teamOption(entity: Entity) {
  const displayName = (entity as GroupEntity).spec?.profile?.displayName;
  return {
    id: stringifyEntityRef(entity),
    name:
      displayName?.trim() || entity.metadata.title?.trim() || entity.metadata.name,
  };
}

function byName(a: { name: string }, b: { name: string }) {
  return a.name.localeCompare(b.name);
}

/** @public */
export class ExecutionsClient implements ExecutionsApi {
  constructor(
    private readonly options: {
      discoveryApi: DiscoveryApi;
      fetchApi: FetchApi;
    },
  ) {}

  getAccess(signal?: AbortSignal) {
    return this.get<ExecutionAccess>('/permissions', signal);
  }

  getAnalytics(query: ExecutionQuery, signal?: AbortSignal) {
    return this.get<ExecutionAnalytics>(
      `/analytics?${queryParams(query)}`,
      signal,
    );
  }

  getExecutions(query: ExecutionQuery, signal?: AbortSignal) {
    return this.get<Pick<ExecutionAnalytics, 'items' | 'page'>>(
      `/executions?${queryParams(query)}`,
      signal,
    );
  }

  getExecutionPage(query: ExecutionQuery, signal?: AbortSignal) {
    return this.get<Pick<ExecutionAnalytics, 'items' | 'page'>>(
      `/analytics/page?${queryParams(query)}`,
      signal,
    );
  }

  getFacets(
    query: ExecutionQuery,
    facet: ExecutionFacet,
    search: string,
    signal?: AbortSignal,
  ) {
    const params = queryParams(query, { facet, facetQuery: search });
    return this.get<ExecutionFacetPage>(`/facets?${params}`, signal);
  }

  private catalog(signal?: AbortSignal) {
    return new CatalogClient({
      discoveryApi: this.options.discoveryApi,
      fetchApi: {
        fetch: (input, init) =>
          this.options.fetchApi.fetch(input, { ...init, signal }),
      },
    });
  }

  async getUserNames(refs: string[], signal?: AbortSignal) {
    const { items } = await this.catalog(signal).getEntitiesByRefs({
      entityRefs: refs,
      fields: ['kind', 'metadata.title', 'spec.profile.displayName'],
    });
    const names: Record<string, string> = {};
    items.forEach((entity, index) => {
      if (entity?.kind.toLowerCase() !== 'user') return;
      const displayName = (entity as UserEntity).spec?.profile?.displayName;
      const name = displayName?.trim() || entity.metadata?.title?.trim();
      if (name) names[refs[index]] = name;
    });
    return names;
  }

  async searchTeams(search: string, signal?: AbortSignal) {
    const { items, pageInfo } = await this.catalog(signal).queryEntities({
      filter: { kind: 'Group' },
      fields: ['kind', ...teamFields],
      fullTextFilter: search.trim()
        ? { term: search.trim(), fields: teamFields }
        : undefined,
      limit: 50,
      totalItems: 'exclude',
    });
    return {
      items: items.map(teamOption).sort(byName),
      hasMore: Boolean(pageInfo.nextCursor),
    };
  }

  async getTeams(signal?: AbortSignal) {
    const teams: { id: string; name: string }[] = [];
    for await (const entities of this.catalog(signal).streamEntities({
      filter: { kind: 'Group' },
      fields: ['kind', ...teamFields],
    })) {
      teams.push(...entities.map(teamOption));
    }
    return teams.sort(byName);
  }

  private async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    const baseUrl = await this.options.discoveryApi.getBaseUrl(
      'template-pulse',
    );
    const response = await this.options.fetchApi.fetch(`${baseUrl}${path}`, {
      signal,
    });
    if (!response.ok) throw await ResponseError.fromResponse(response);
    return response.json();
  }
}
