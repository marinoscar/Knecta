/** The two databases of the suite, each a DuckDB session of its own that holds its own schema only (tests; no server). */
import { DuckDBSession } from '../../../../connections/drivers/duckdb.util';
import { buildKeyReadSql, parseKeyRead } from '../../../../discovery/key-read-sql';
import { buildIntegerRangeSql, buildKeyCopySql, buildUniquenessSql, parseIntegerRangeRow, parseKeyCopyRow, parseUniquenessRow } from '../../../../discovery/relationship-proof-sql';
import type { CrossSourceProofRunner } from '../../../../semantic-models/agent/relationships/cross-source/prove-across-sources';
import { packParts } from '../../../suites/pack-sources';
import { insertStatementsFor } from '../../../suites/suite-database';
import { loadPack } from '../../../suites/suite-registry';
import { KNECTA_TWO_SOURCES_PACK } from '../pack';

export const MODEL_SOURCES = [
  { key: 'erp', connectionId: 'conn-erp', connectionName: 'ERP', databaseName: 'bench', dbType: 'postgresql' },
  { key: 'support', connectionId: 'conn-support', connectionName: 'Support', databaseName: 'bench_support', dbType: 'postgresql' },
];

export async function openDatabases() {
  const suite = loadPack(KNECTA_TWO_SOURCES_PACK);
  const data = suite.manifest.buildData();
  const sessions = new Map<string, DuckDBSession>();
  for (const { key, manifest, schemaSql } of packParts(suite)) {
    const session = await DuckDBSession.createInMemory();
    await session.exec(schemaSql);
    for (const table of manifest.tableOrder) for (const sql of insertStatementsFor(manifest.schemaName, data[table], 500)) await session.exec(sql);
    sessions.set(`conn-${key}`, session);
  }
  const query = (connectionId: string, sql: string) => sessions.get(connectionId)!.query(sql);

  /** `DiscoveryService.executeQuery`; numbers as text, as a warehouse returns decimals. */
  const executeQuery = async (connectionId: string, sql: string, maxRows: number) => {
    const { columns, rows } = await query(connectionId, sql);
    return { data: { columns, rows: rows.slice(0, maxRows), rowCount: rows.length, truncated: rows.length > maxRows } };
  };

  const table = (t: { schema: string; table: string }) => `"${t.schema}"."${t.table}"`;
  const proofRunner = {
    async readKeys(connectionId, _db, request) {
      return { data: parseKeyRead(request, (await query(connectionId, buildKeyReadSql('duckdb', table(request.table), request))).rows) };
    },
    async runRelationshipProof(connectionId, _db, request) {
      if (request.kind === 'uniqueness') {
        const { rows } = await query(connectionId, buildUniquenessSql({ tableRef: table(request), columns: request.columns }));
        return { data: parseUniquenessRow(rows[0]) };
      }
      if (request.kind === 'integer_range') {
        const { rows } = await query(connectionId, buildIntegerRangeSql({ tableRef: table(request), columns: [request.column] }));
        return { data: parseIntegerRangeRow(rows[0]) };
      }
      if (request.kind === 'key_copy') {
        const { rows } = await query(connectionId, buildKeyCopySql({ ...request, tableRef: table(request) }));
        return { data: parseKeyCopyRow(rows[0]) };
      }
      throw new Error(`unexpected ${request.kind}`);
    },
    async listColumns(connectionId, _db, schema, name) {
      const { rows } = await query(connectionId, `SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = '${schema}' AND table_name = '${name}'`);
      return { data: rows.map(([column, type]) => ({ name: column, dataType: String(type).toLowerCase(), nativeType: String(type).toLowerCase() })) };
    },
  } as CrossSourceProofRunner;

  return { suite, data, executeQuery, proofRunner, close: () => Promise.all([...sessions.values()].map((s) => s.close())) };
}
