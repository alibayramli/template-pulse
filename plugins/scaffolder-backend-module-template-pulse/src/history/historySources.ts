import type { Knex } from 'knex';
import { NotAllowedError } from '@backstage/errors';
import {
  AuthorizeResult,
  type PermissionCondition,
  type PermissionCriteria,
  type QueryPermissionResponse,
} from '@backstage/plugin-permission-common';
import type {
  ExecutionFacet,
  ExecutionQuery,
} from '@abayramli/backstage-plugin-template-pulse-common';

export type HistoryQuery = ExecutionQuery & { teamMembers?: string[] };

function applyConditions(
  query: Knex.QueryBuilder,
  criteria: PermissionCriteria<PermissionCondition>,
) {
  if ('allOf' in criteria) {
    if (!criteria.allOf.length) query.whereRaw('1 = 1');
    for (const condition of criteria.allOf)
      query.andWhere(builder => applyConditions(builder, condition));
  } else if ('anyOf' in criteria) {
    if (!criteria.anyOf.length) query.whereRaw('1 = 0');
    else
      query.andWhere(builder => {
        for (const condition of criteria.anyOf)
          builder.orWhere(branch => applyConditions(branch, condition));
      });
  } else if ('not' in criteria) {
    query.whereNot(builder => applyConditions(builder, criteria.not));
  } else {
    const owners = criteria.params?.createdBy;
    if (
      criteria.resourceType !== 'scaffolder-task' ||
      criteria.rule !== 'IS_TASK_OWNER' ||
      !Array.isArray(owners) ||
      !owners.every(owner => typeof owner === 'string')
    ) {
      // Never drop a policy condition that this database adapter cannot enforce.
      throw new NotAllowedError(
        'Database history does not support this task permission condition. Use the service history source for custom task rules.',
      );
    }
    query.whereIn('t.created_by', owners);
  }
}

export function applyDateRange(
  source: Knex.QueryBuilder,
  column: string,
  postgres: boolean,
  range: Pick<ExecutionQuery, 'from' | 'to'>,
) {
  const timestamp = (value: string) =>
    postgres ? value : value.slice(0, 19).replace('T', ' ');
  source.where(column, '>=', timestamp(range.from)).where(column, '<', timestamp(range.to));
}

export function executionSources(
  db: Knex,
  postgres: boolean,
  query: HistoryQuery,
  callerRef: string,
  decision: QueryPermissionResponse,
  filterToSkip?: ExecutionFacet,
) {
  const json = (column: string, path: string[]) =>
    postgres
      ? `(${column}::jsonb #>> '{${path.join(',')}}')`
      : `json_extract(${column}, '$.${path.join('.')}')`;
  const userRef = `COALESCE(t.created_by, ${json('t.spec', [
    'user',
    'ref',
  ])})`;
  const templateRef = `COALESCE(${json('t.spec', [
    'templateInfo',
    'entityRef',
  ])}, 'unknown')`;
  const templateName = `COALESCE(${json('t.spec', [
    'templateInfo',
    'entity',
    'metadata',
    'title',
  ])}, ${json('t.spec', [
    'templateInfo',
    'entity',
    'metadata',
    'name',
  ])}, ${json('t.spec', ['templateInfo', 'entityRef'])}, 'Unknown template')`;
  const base = db('tasks as t');
  if (decision.result === AuthorizeResult.CONDITIONAL)
    applyConditions(base, decision.conditions);
  if (query.scope === 'mine') base.whereRaw(`${userRef} = ?`, [callerRef]);
  else if (filterToSkip !== 'user' && query.userRef) base.whereRaw(`${userRef} = ?`, [query.userRef]);
  if (query.teamMembers) {
    if (query.teamMembers.length)
      base.whereRaw(
        `${userRef} IN (${query.teamMembers.map(() => '?').join(', ')})`,
        query.teamMembers,
      );
    else base.whereRaw('1 = 0');
  }

  // Membership intersects task permissions before any counts or filter options.
  const metadata = (source: Knex.QueryBuilder) =>
    source
      .clone()
      .select(
        't.id',
        't.status',
        't.created_at',
        db.raw(`${templateRef} AS template_ref`),
        db.raw(`${templateName} AS template_name`),
        db.raw(`${userRef} AS user_ref`),
      );

  const filtered = base.clone();
  if (!query.allTime) applyDateRange(filtered, 't.created_at', postgres, query);
  if (filterToSkip !== 'template' && query.templateRef)
    filtered.whereRaw(`${templateRef} = ?`, [query.templateRef]);
  return { filteredRuns: metadata(filtered), pageMetadata: metadata(base) };
}
