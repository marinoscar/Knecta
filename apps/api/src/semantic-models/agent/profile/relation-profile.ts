/**
 * The profile of a query dataset (#673, docs/research/datasets-from-a-query.md
 * section 14.3): what a regeneration describes its fields from.
 *
 * The same profiler as for a table (`profileTable`), with the same sample
 * size, sample rules and deny patterns, reading the relation of the query
 * instead of a table: every statement is built by `table-profile-sql.ts` over
 * `datasetRelationSql` and runs in one read-only session, behind the shared
 * read-only validator. The stored query is checked against the rules of a
 * dataset query first; one that does not pass reaches no warehouse.
 *
 * A query has no table comment, no declared constraint and no foreign key.
 * Its key is the primary key the dataset holds. Nothing here logs: values,
 * and the query text, stay out of every message.
 */
import type { ColumnInfo } from '../../../connections/drivers/driver.interface';
import {
  buildColumnStatsSql,
  buildTopValuesOfColumnsSql,
  buildTopValuesSql,
  buildUniqueColumnsSql,
  parseColumnStatsRow,
  parseTopValuesOfColumns,
  parseUniqueColumnsRow,
} from '../../../discovery/table-profile-sql';
import {
  type RelationDiscovery,
  type RelationSource,
  prepareDatasetRelation,
  relationFailureCode,
  withDatasetRelation,
} from '../../sources/dataset-relation-session';
import { compileDenyPatterns } from '../../../ontologies/value-index/deny-patterns';
import { sensitiveFieldsOfQueryDataset } from '../../sources/dataset-query';
import { tableKey } from '../../sources/dataset-source';
import { ProfileDiscovery, ProfileSettings, TableProfile, TableProfileError, profileTable } from './table-profile';

export interface ProfileQueryDatasetInput {
  /** The stored dataset; its `source` is the query. */
  dataset: unknown;
  /** The sources of the run, with their engines. */
  sources: readonly RelationSource[];
  /** `(query).<dataset>`, as the run names it. */
  tableName: string;
  settings: ProfileSettings;
  /** `semanticModel.queryDatasets.testTimeoutSeconds`, in milliseconds. */
  statementTimeoutMs: number;
}

const MESSAGES: Record<string, string> = {
  multi_source_not_supported: 'A query over several sources is not read yet',
  input_too_large: 'A table the query reads has more rows than are read for a query over several sources; nothing was profiled over a part of them',
  input_type_not_supported: 'A column of a table the query reads has a type or a value that cannot be read exactly outside its database; nothing was profiled',
  database_unknown: 'The query does not say which database of a source a table is in',
  input_not_loaded: 'A table the query reads could not be loaded',
  source_unresolved: 'The source of the query is not a source of the model',
  engine_not_supported: 'No dataset query runs on this kind of connection',
  query_not_read_only: 'The stored query does not pass the read-only rules; nothing was sent',
  query_table_not_in_model: 'The stored query reads a table outside the sources of the model; nothing was sent',
  query_fails: 'The query fails on the database',
  query_column_missing: 'The query names a column that no longer exists',
  query_table_missing: 'The query reads a table that no longer exists',
  timeout: 'The query did not answer within the time limit',
  permission_denied: 'The login may not read what the query reads',
  not_supported: 'The connection cannot run the query',
  connection_unavailable: 'The connection could not be read',
};

const failed = (reasonCode: string): TableProfileError =>
  new TableProfileError(reasonCode, MESSAGES[reasonCode] ?? 'The query dataset could not be profiled');

/** Throws `TableProfileError` with a reason code when the query cannot be read; never a database message. */
export async function profileQueryDataset(discovery: RelationDiscovery, input: ProfileQueryDatasetInput): Promise<TableProfile> {
  const dataset = input.dataset as { name?: unknown; primary_key?: unknown } | null;
  const name = typeof dataset?.name === 'string' ? dataset.name : '';
  // #676: a query over several sources is profiled too, in DuckDB, each table read whole up to the row cap
  const prepared = prepareDatasetRelation(input.dataset, input.sources, { crossSource: true });
  if (!prepared.ok) throw failed(prepared.reasonCode);
  const primaryKey = new Set((Array.isArray(dataset?.primary_key) ? dataset!.primary_key : []).map((c: unknown) => String(c).toLowerCase()));

  let profile: TableProfile;
  try {
    profile = await withDatasetRelation(discovery, prepared, { statementTimeoutMs: input.statementTimeoutMs }, async (session) => {
      // The columns first: without them there is nothing to describe, and the reason is the database's
      let columns: ColumnInfo[];
      try {
        columns = (await session.columns()).map((c) => ({
          name: c.name,
          dataType: c.dataType,
          nativeType: c.dataType,
          isNullable: true,
          isPrimaryKey: primaryKey.has(c.name.toLowerCase()),
        }));
      } catch (error) {
        throw failed(relationFailureCode(error));
      }
      const reader: ProfileDiscovery = {
        listColumns: async () => ({ data: columns }),
        getTableComment: async () => ({ data: null }),
        listUniqueConstraints: async () => ({ data: [] }),
        profileColumnStats: async (_c, _d, _s, _t, specs, sampleRows) => {
          const result = await session.query(buildColumnStatsSql(session.relation(), specs, sampleRows, null, session.dialect), 1);
          return { data: parseColumnStatsRow(result.rows[0] ?? [], specs.length) };
        },
        getTopValuesOfColumns: async (_c, _d, _s, _t, names, sampleRows, limit) => {
          const result = await session.query(buildTopValuesOfColumnsSql(session.relation(), names, sampleRows, limit, null, session.dialect), names.length * limit);
          return { data: parseTopValuesOfColumns(result.rows, names.length) };
        },
        countUniqueColumns: async (_c, _d, _s, _t, names) => {
          const result = await session.query(buildUniqueColumnsSql(session.relation(), names, session.dialect), 1);
          return { data: parseUniqueColumnsRow(result.rows[0] ?? [], names.length) };
        },
        getTopColumnValues: async (_c, _d, _s, _t, column, sampleRows, limit) => {
          const result = await session.query(buildTopValuesSql(session.relation(), column, sampleRows, limit, null, session.dialect), limit);
          return { data: result.rows.map((r) => (r[0] === null || r[0] === undefined ? '' : String(r[0]))).filter((v) => v !== '') };
        },
      };
      return profileTable(reader, {
        connectionId: prepared.source.connectionId,
        databaseName: prepared.database ?? '',
        tableFQN: input.tableName,
        foreignKeys: [],
        rowCountEstimate: null,
        settings: input.settings,
        // No sample value of a column the query derives from a sensitive one reaches a describe prompt
        isSensitiveColumn: sensitiveFieldsOfQueryDataset(input.dataset, compileDenyPatterns(input.settings.denyPatterns), prepared.dialect),
      });
    });
  } catch (error) {
    if (error instanceof TableProfileError) throw error;
    // The session could not be opened
    throw failed(relationFailureCode(error, true));
  }
  return { ...profile, name, queryDataset: name, queryReads: [...new Set(prepared.reads.map((r) => tableKey(r)))] };
}
