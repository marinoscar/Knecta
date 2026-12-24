/**
 * #673 with #645: the proof between two connections with a query dataset at
 * either end. The keys of that end are read through its query, written as a
 * CTE in front of the statement built in code (`relationRefs`, as the
 * discovery service does); the statements run on DuckDB, one session per
 * connection.
 *
 * A caller that gives no sources (the Ontology Doctor, until #675), a query
 * that reads several sources (#676) and a stored query that no longer passes
 * the rules send nothing.
 */
import { DuckDBSession } from '../../../../../connections/drivers/duckdb.util';
import { relationRefs } from '../../../../../discovery/discovery.service';
import { buildKeyReadSql, parseKeyRead } from '../../../../../discovery/key-read-sql';
import { buildIntegerRangeSql, buildUniquenessSql, parseIntegerRangeRow, parseUniquenessRow } from '../../../../../discovery/relationship-proof-sql';
import type { OSIDataset } from '../../../osi/types';
import { proposalFromFragment } from '../../../../elements/relationship-recheck';
import { CrossSourceError, crossSourceOfRelation } from '../../../../sources/cross-source-relation';
import { QUERY_NOT_READ_ONLY } from '../../../../sources/dataset-relation';
import { QUERY_DATASET_NOT_SUPPORTED_YET, setDatasetQuery } from '../../../../sources/dataset-source';
import { CrossSourceProofRunner, proveAcrossSources } from '../prove-across-sources';
import { isCrossSourceProof, proveBetween } from '../prove-between';
import { AT, SOURCES } from './duck-warehouse';

const MARKER = 'query_marker_673_645';
const SQL = `SELECT o.customer_id, SUM(o.amount) AS total FROM public.orders o WHERE o.note <> '${MARKER}' GROUP BY o.customer_id`;
const field = (name: string, dataType = 'text') => ({
  name,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
  custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { data_type: dataType } }) }],
});
const keyed = (sourceKey: string) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source_key: sourceKey } }) }];

/** `customer_totals` is a query over connection a; `customers` and `visits` are tables of connection b. */
function datasets(sql = SQL, sourceKeys = [SOURCES[0].key]): OSIDataset[] {
  const totals = { name: 'customer_totals', source: 'x', primary_key: ['customer_id'], fields: [field('customer_id'), field('total', 'numeric')] } as unknown as OSIDataset;
  setDatasetQuery(totals, sql, sourceKeys);
  const customers = { name: 'customers', source: 'db.public.customers', primary_key: ['customer_id'], fields: [field('customer_id'), field('other')], custom_extensions: keyed('b') };
  const visits = { name: 'visits', source: 'db.public.visits', fields: [field('customer_id')], custom_extensions: keyed('b') };
  return [totals, customers as unknown as OSIDataset, visits as unknown as OSIDataset];
}

const code = (i: number) => `c-${i * 13}`;

/** Two connections with the tables above; `shift` moves the keys of connection b away from those of a. */
async function warehouse(shift = 0) {
  const sessions: Record<string, DuckDBSession> = { 'conn-a': await DuckDBSession.createInMemory(), 'conn-b': await DuckDBSession.createInMemory() };
  for (const s of Object.values(sessions)) await s.exec(`ATTACH ':memory:' AS db; USE db; CREATE SCHEMA public`);
  const rows = (n: number, row: (i: number) => string) => Array.from({ length: n }, (_, i) => `(${row(i + 1)})`).join(', ');
  // 40 customers with two orders each
  await sessions['conn-a'].exec(`CREATE TABLE public.orders (customer_id VARCHAR, amount DECIMAL(18,2), note VARCHAR)`);
  await sessions['conn-a'].exec(`INSERT INTO public.orders VALUES ${rows(80, (i) => `'${code(((i - 1) % 40) + 1)}', ${i}, 'n'`)}`);
  await sessions['conn-b'].exec(`CREATE TABLE public.customers (customer_id VARCHAR, other VARCHAR)`);
  await sessions['conn-b'].exec(`INSERT INTO public.customers VALUES ${rows(60, (i) => `'${code(i + shift)}', 'o-${i}'`)}`);
  await sessions['conn-b'].exec(`CREATE TABLE public.visits (customer_id VARCHAR)`);
  await sessions['conn-b'].exec(`INSERT INTO public.visits VALUES ${rows(90, (i) => `'${code(((i - 1) % 30) + 1 + shift)}'`)}`);

  const statements: { connectionId: string; sql: string }[] = [];
  const run = async (connectionId: string, sql: string) => {
    statements.push({ connectionId, sql });
    return (await sessions[connectionId].query(sql)).rows;
  };
  // As DiscoveryService builds each statement for PostgreSQL: a query dataset as a CTE in front, a table as schema.table
  const runner: CrossSourceProofRunner = {
    async readKeys(connectionId, database, request) {
      const { refs, withClause } = relationRefs('postgresql', database, [{ name: 'knecta_rows', of: request.table }]);
      return { data: parseKeyRead(request, await run(connectionId, withClause + buildKeyReadSql('duckdb', refs[0], request))) };
    },
    async runRelationshipProof(connectionId, database, request) {
      if (request.kind !== 'uniqueness' && request.kind !== 'integer_range') throw new Error(`the proof across sources asks for no ${request.kind}`);
      const { refs, withClause } = relationRefs('postgresql', database, [{ name: 'knecta_rows', of: request }]);
      if (request.kind === 'uniqueness') {
        return { data: parseUniquenessRow((await run(connectionId, withClause + buildUniquenessSql({ tableRef: refs[0], columns: request.columns })))[0]) };
      }
      return { data: parseIntegerRangeRow((await run(connectionId, withClause + buildIntegerRangeSql({ tableRef: refs[0], columns: [request.column] })))[0]) };
    },
    async listColumns(connectionId, _database, _schema, table) {
      statements.push({ connectionId, sql: `catalog:${table}` });
      return { data: [{ name: 'customer_id', dataType: 'text', nativeType: 'VARCHAR' }, { name: 'other', dataType: 'text', nativeType: 'VARCHAR' }] as never };
    },
  };
  return { runner, statements, close: () => Promise.all(Object.values(sessions).map((s) => s.close())) };
}

/** A runner on which every method counts as a warehouse call. */
function untouched() {
  const calls: string[] = [];
  const proxy = new Proxy(
    {},
    {
      get: (_t, name) => (..._args: unknown[]) => {
        calls.push(String(name));
        throw new Error('a statement was sent');
      },
    },
  );
  return { proxy: proxy as never, calls };
}

const fragment = (from: string, to: string) => ({ name: 'j', from, to, from_columns: ['customer_id'], to_columns: ['customer_id'] });
const OPTIONS = { profiles: [], sampleKeys: 5000 };

describe('the proof across sources with a query dataset (#673, #645)', () => {
  it('from a query dataset to a table of another connection: the keys are read through the query, and the proof passes', async () => {
    const all = datasets();
    const w = await warehouse();
    try {
      const proof = await proveBetween(proposalFromFragment('j', 'user', fragment('customer_totals', 'customers'), all), SOURCES, { ...OPTIONS, datasets: all }, w.runner);
      expect([proof.checkStatus, proof.reasonCode ?? null]).toEqual(['passed', null]);
      const onA = w.statements.filter((s) => s.connectionId === 'conn-a');
      expect(onA.length).toBeGreaterThan(0);
      // Every statement on the connection of the query reads it as a CTE, never a table called like the dataset
      for (const s of onA) {
        expect(s.sql.startsWith(`WITH knecta_rows AS (\n${SQL}\n)\n`)).toBe(true);
        expect(s.sql).not.toContain('customer_totals');
      }
      // The other connection never sees the query
      for (const s of w.statements.filter((x) => x.connectionId === 'conn-b')) expect(s.sql).not.toContain(MARKER);
      // No catalog is asked for the columns of a query
      expect(w.statements.filter((s) => s.sql === 'catalog:customer_totals')).toEqual([]);
      expect(JSON.stringify(proof)).not.toContain(MARKER);
    } finally {
      await w.close();
    }
  });

  it('to a query dataset from a table of another connection: its uniqueness is counted over the query, and the proof passes', async () => {
    const all = datasets();
    const w = await warehouse();
    try {
      const proof = await proveBetween(proposalFromFragment('j', 'user', fragment('visits', 'customer_totals'), all), SOURCES, { ...OPTIONS, datasets: all }, w.runner);
      expect([proof.checkStatus, proof.reasonCode ?? null]).toEqual(['passed', null]);
      const onA = w.statements.filter((s) => s.connectionId === 'conn-a');
      expect(onA.length).toBeGreaterThan(0);
      for (const s of onA) expect(s.sql.startsWith(`WITH knecta_rows AS (\n${SQL}\n)\n`)).toBe(true);
    } finally {
      await w.close();
    }
  });

  it('keys that do not match fail with the reason code of the proof across sources', async () => {
    const all = datasets();
    const w = await warehouse(1000);
    try {
      const proof = await proveBetween(proposalFromFragment('j', 'user', fragment('customer_totals', 'customers'), all), SOURCES, { ...OPTIONS, datasets: all }, w.runner);
      expect([proof.checkStatus, proof.reasonCode]).toEqual(['failed', 'join_empty']);
    } finally {
      await w.close();
    }
  });

  it.each([
    ['a write', `DELETE FROM public.orders WHERE note = '${MARKER}'`],
    ['two statements', `SELECT o.customer_id FROM public.orders o; DROP TABLE public.orders`],
    ['a table of no source of the model', `SELECT o.customer_id FROM other_db.public.orders o WHERE o.note <> '${MARKER}'`],
  ])('a stored query that no longer passes the rules (%s): inconclusive with QUERY_NOT_READ_ONLY, and the runner is never called', async (_name, sql) => {
    const all = datasets(sql);
    const { proxy, calls } = untouched();
    for (const [from, to] of [['customer_totals', 'customers'], ['visits', 'customer_totals']]) {
      const proof = await proveBetween(proposalFromFragment('j', 'user', fragment(from, to), all), SOURCES, { ...OPTIONS, datasets: all }, proxy);
      expect(proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: QUERY_NOT_READ_ONLY });
      expect(proof.evidence.warehouseQueries).toBe(0);
      expect(JSON.stringify(proof)).not.toContain(MARKER);
    }
    expect(calls).toEqual([]);
  });

  it('the rules are checked again where the statement is built: a refused query throws before anything runs', () => {
    const [totals] = datasets(`DELETE FROM public.orders WHERE note = '${MARKER}'`);
    const build = () => relationRefs('postgresql', 'db', [{ name: 'knecta_rows', of: { schema: '', table: 'customer_totals', relation: { dataset: totals, sources: SOURCES } } }]);
    expect(build).toThrow(expect.objectContaining({ code: QUERY_NOT_READ_ONLY }));
    let message = '';
    try {
      build();
    } catch (error) {
      message = String((error as Error).message);
    }
    expect(message).not.toContain(MARKER);
  });

  // #676: a query over several sources writes each table with its source in front, and runs in DuckDB
  const ACROSS = `SELECT o.customer_id, SUM(o.amount) AS total FROM a.public.orders o JOIN b.public.visits v ON v.customer_id = o.customer_id WHERE o.note <> '${MARKER}' GROUP BY o.customer_id`;

  it('a query over several sources that is not written for them does not pass the rules: inconclusive, nothing sent (#676)', async () => {
    const all = datasets(SQL, [SOURCES[0].key, SOURCES[1].key]);
    const { proxy, calls } = untouched();
    const proof = await proveBetween(proposalFromFragment('j', 'user', fragment('customer_totals', 'customers'), all), SOURCES, { ...OPTIONS, datasets: all }, proxy);
    expect(proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: QUERY_NOT_READ_ONLY });
    expect(calls).toEqual([]);
  });

  it('proveAcrossSources reads a query dataset over several sources only for a caller that says so (#676)', async () => {
    const all = datasets(ACROSS, [SOURCES[0].key, SOURCES[1].key]);
    const { proxy, calls } = untouched();
    const proof = await proveAcrossSources(proposalFromFragment('j', 'user', fragment('customer_totals', 'customers'), all), AT, { ...OPTIONS, datasets: all, sources: SOURCES }, proxy);
    expect(proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: QUERY_DATASET_NOT_SUPPORTED_YET });
    expect(calls).toEqual([]);
  });

  it('proveBetween proves a query dataset over several sources across sources: each statement reads one dataset, through its relation (#676)', async () => {
    const all = datasets(ACROSS, [SOURCES[0].key, SOURCES[1].key]);
    const requests: { connectionId: string; kind: string; crossSource: boolean }[] = [];
    // The discovery service runs a statement over such a dataset in DuckDB; here a table of it is over the row cap
    const runner: CrossSourceProofRunner = {
      async readKeys(connectionId: string, _database: string, request: any) {
        requests.push({ connectionId, kind: request.kind, crossSource: crossSourceOfRelation(request.table.relation) !== null });
        throw new CrossSourceError('input_too_large', { sourceKey: 'a', table: 'public.orders' });
      },
      async runRelationshipProof() {
        throw new Error('not asked for');
      },
      async listColumns() {
        return { data: [] };
      },
    } as unknown as CrossSourceProofRunner;
    const proof = await proveBetween(proposalFromFragment('j', 'user', fragment('customer_totals', 'customers'), all), SOURCES, { ...OPTIONS, datasets: all }, runner);
    expect(proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'input_too_large' });
    expect(isCrossSourceProof(proof)).toBe(true);
    // The dataset is on no connection: the statement names none, and carries the relation of the dataset
    expect(requests).toEqual([{ connectionId: '', kind: 'sample', crossSource: true }]);
    expect(JSON.stringify(proof)).not.toContain(MARKER);
  });

  it.each([
    ['from a query dataset', 'customer_totals', 'customers'],
    ['to a query dataset', 'customers', 'customer_totals'],
  ])('proveAcrossSources %s without the sources of the model (the Ontology Doctor, #675): inconclusive, and the runner is never called', async (_name, from, to) => {
    const all = datasets();
    const { proxy, calls } = untouched();
    const proof = await proveAcrossSources(proposalFromFragment('j', 'user', fragment(from, to), all), AT, { ...OPTIONS, datasets: all }, proxy);
    expect(proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: QUERY_DATASET_NOT_SUPPORTED_YET });
    expect(calls).toEqual([]);
    expect(JSON.stringify(proof)).not.toContain(MARKER);
  });
});
