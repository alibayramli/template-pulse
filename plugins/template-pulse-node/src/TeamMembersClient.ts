import type {
  AuthService,
  BackstageCredentials,
  DiscoveryService,
} from '@backstage/backend-plugin-api';
import { CatalogClient } from '@backstage/catalog-client';
import {
  RELATION_HAS_MEMBER,
  stringifyEntityRef,
  type UserEntity,
} from '@backstage/catalog-model';
import { InputError } from '@backstage/errors';

/** Resolve current direct group members on behalf of the caller. @public */
export class TeamMembersClient {
  constructor(
    private readonly options: {
      auth: AuthService;
      discovery: DiscoveryService;
    },
  ) {}

  private async client(credentials: BackstageCredentials, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const catalog = new CatalogClient({
      discoveryApi: this.options.discovery,
      fetchApi: {
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            signal: signal
              ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
              : AbortSignal.timeout(30_000),
          }),
      },
    });
    const { token } = await this.options.auth.getPluginRequestToken({
      onBehalfOf: credentials,
      targetPluginId: 'catalog',
    });
    return { catalog, token };
  }

  async searchUserNames(
    search: string,
    credentials: BackstageCredentials,
    limit: number,
    signal?: AbortSignal,
  ) {
    const pages = this.streamUserNames(search, credentials, signal, limit);
    const first = await pages.next();
    return first.value ?? new Map<string, string>();
  }

  async *streamUserNames(
    search: string,
    credentials: BackstageCredentials,
    signal?: AbortSignal,
    pageSize?: number,
  ) {
    const { catalog, token } = await this.client(credentials, signal);
    const fields = ['metadata.name', 'metadata.title', 'spec.profile.displayName'];
    const pages = catalog.streamEntities(
      {
        filter: { kind: 'User' },
        fields: ['kind', 'metadata.namespace', ...fields],
        fullTextFilter: { term: search, fields },
        pageSize,
      },
      { token },
    );
    for await (const items of pages) {
      yield new Map(
        items.map(entity => [
          stringifyEntityRef(entity),
          (entity as UserEntity).spec?.profile?.displayName?.trim() ||
            entity.metadata.title?.trim() ||
            entity.metadata.name,
        ]),
      );
    }
  }

  async getMembers(
    teamRef: string,
    credentials: BackstageCredentials,
    signal?: AbortSignal,
  ) {
    const { catalog, token } = await this.client(credentials, signal);
    const group = await catalog.getEntityByRef(teamRef, { token });
    if (!group)
      throw new InputError('The selected team no longer exists in the catalog.');
    return [
      ...new Set(
        (group.relations ?? [])
          .filter(relation => relation.type === RELATION_HAS_MEMBER)
          .map(relation => relation.targetRef.toLowerCase())
          .filter(ref => ref.startsWith('user:')),
      ),
    ];
  }
}
