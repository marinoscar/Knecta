/**
 * Two "connections", each an in-memory DuckDB session that runs the SQL built
 * in code for key reads and relationship proofs, so that the proof across
 * sources is tested on what its statements return. No server.
 */
import { DuckDBSession } from '../../../../../connections/drivers/duckdb.util';
import { createTypedTable } from '../../../../../connections/drivers/duckdb-tables';
import { KeyReadRequest, buildKeyReadSql, parseKeyRead } from '../../../../../discovery/key-read-sql';
import {
  RelationshipProofRequest,
  buildIntegerRangeSql,
  buildKeyCopySql,
  buildUniquenessSql,
  parseIntegerRangeRow,
  parseKeyCopyRow,
  parseUniquenessRow,
} from '../../../../../discovery/relationship-proof-sql';
import { quoteIdent } from '../../../../../discovery/table-profile-sql';
import { dataset, extension } from '../../../../sources/__tests__/two-sources.fixture';
import type { OSIDataset, OSIField } from '../../../osi/types';
import type { TableProfile } from '../../../profile/table-profile';
import type { RunSource } from '../../../../sources/run-sources';
import type { CrossSourceProofRunner } from '../prove-across-sources';
import type { ProposedRelationship } from '../../relationship-proposals';

export interface Column {
  name: string;
  /** The type the warehouse, the profile and the document record. */
  type: string;
  values: unknown[];
  isKey?: boolean;
  /** What the catalog says on top of `type`. */
  nativeType?: string;
  numericScale?: number;
}

export interface Table {
  side: 'a' | 'b';
  name: string;
  columns: Column[];
}

export const SOURCES: RunSource[] = [
  { key: 'a', connectionId: 'conn-a', databaseName: 'db', dbType: 'postgresql' },
  { key: 'b', connectionId: 'conn-b', databaseName: 'db', dbType: 'snowflake' },
];

export const AT = {
  from: { sourceKey: 'a', connectionId: 'conn-a', database: 'db' },
  to: { sourceKey: 'b', connectionId: 'conn-b', database: 'db' },
};

export const column = (name: string, type: string, values: unknown[], extra: Partial<Column> = {}): Column => ({ name, type, values, ...extra });
export const range = (n: number, value: (i: number) => unknown = (i) => i): unknown[] => Array.from({ length: n }, (_, i) => value(i + 1));

const DUCK_TYPE: Record<string, string> = { integer: 'BIGINT', numeric: 'DECIMAL(18,2)', text: 'VARCHAR', float: 'DOUBLE', date: 'DATE' };

export const datasetOf = (t: Table): OSIDataset => {
  const keys = t.columns.filter((c) => c.isKey).map((c) => c.name);
  const fields = t.columns.map(
    (c): OSIField => ({
      name: c.name,
      expression: { dialects: [{ dialect: 'ANSI_SQL', expression: c.name }] },
      custom_extensions: extension({ data_type: c.type }),
    }),
  );
  return dataset(t.name, `db.public.${t.name}`, t.side, fields, keys.length > 0 ? { primary_key: keys } : {});
};

export const profileOf = (t: Table): TableProfile =>
  ({
    sourceKey: t.side,
    database: 'db',
    schema: 'public',
    name: t.name,
    table: `public.${t.name}`,
    rowCountEstimate: t.columns[0].values.length,
    declaredUniqueKeys: [],
    columns: t.columns.map((c) => ({
      name: c.name,
      dataType: c.type,
      isPrimaryKey: c.isKey === true,
      isUnique: c.isKey === true,
      allEmpty: false,
      distinctCount: new Set(c.values).size,
      min: null,
      max: null,
      sampleValues: c.values.slice(0, 5).map(String),
    })),
  }) as unknown as TableProfile;

export interface Call {
  method: 'readKeys' | 'runRelationshipProof' | 'listColumns';
  connectionId: string;
  request?: KeyReadRequest | RelationshipProofRequest;
}

export async function duckWarehouse(tables: Table[]) {
  const sessions: Record<string, DuckDBSession> = {
    'conn-a': await DuckDBSession.createInMemory(),
    'conn-b': await DuckDBSession.createInMemory(),
  };
  for (const t of tables) {
    const rows = t.columns[0].values.map((_, i) => t.columns.map((c) => c.values[i]));
    await createTypedTable(sessions[`conn-${t.side}`], {
      name: t.name,
      columns: t.columns.map((c) => ({ name: c.name, type: c.nativeType ?? DUCK_TYPE[c.type] ?? 'VARCHAR' })),
      rows,
    });
  }
  const calls: Call[] = [];
  const query = async (connectionId: string, sql: string) => (await sessions[connectionId].query(sql)).rows;
  const runner: CrossSourceProofRunner = {
    async readKeys(connectionId, _database, request) {
      calls.push({ method: 'readKeys', connectionId, request });
      const sql = buildKeyReadSql('duckdb', quoteIdent(request.table.table), request);
      return { data: parseKeyRead(request, await query(connectionId, sql)) };
    },
    async runRelationshipProof(connectionId, _database, request) {
      calls.push({ method: 'runRelationshipProof', connectionId, request });
      if (request.kind === 'uniqueness') {
        const sql = buildUniquenessSql({ tableRef: quoteIdent(request.table), columns: request.columns });
        return { data: parseUniquenessRow((await query(connectionId, sql))[0]) };
      }
      if (request.kind === 'integer_range') {
        const sql = buildIntegerRangeSql({ tableRef: quoteIdent(request.table), columns: [request.column] });
        return { data: parseIntegerRangeRow((await query(connectionId, sql))[0]) };
      }
      if (request.kind === 'key_copy') {
        const sql = buildKeyCopySql({ ...request, tableRef: quoteIdent(request.table) });
        return { data: parseKeyCopyRow((await query(connectionId, sql))[0]) };
      }
      throw new Error(`the proof across sources asks for no ${request.kind}`);
    },
    async listColumns(connectionId, _database, _schema, table) {
      calls.push({ method: 'listColumns', connectionId });
      const found = tables.find((t) => t.name === table && `conn-${t.side}` === connectionId);
      return {
        data: (found?.columns ?? []).map((c) => ({ name: c.name, dataType: c.type, nativeType: c.nativeType ?? c.type, numericScale: c.numericScale })),
      };
    },
  };
  return { runner, calls, close: () => Promise.all(Object.values(sessions).map((s) => s.close())) };
}

export const relationship = (
  from: string,
  fromColumns: string[],
  to: string,
  toColumns: string[],
  extra: Partial<ProposedRelationship> = {},
): ProposedRelationship => ({
  id: 'x1',
  name: `${from}_to_${to}`,
  from,
  to,
  fromColumns,
  toColumns,
  fromSchema: 'public',
  fromTable: from,
  toSchema: 'public',
  toTable: to,
  origin: 'inferred',
  nameEvidence: true,
  ...extra,
});
