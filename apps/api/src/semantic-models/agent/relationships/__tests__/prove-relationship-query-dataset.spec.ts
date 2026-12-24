/**
 * The relationship proof and query datasets. With the sources of the model
 * (#673) a query dataset at either end is read through its query: every
 * request of the proof carries the dataset as its `relation`, and the
 * statement is built from it where it runs. A stored query that no longer
 * passes the rules sends nothing (`QUERY_NOT_READ_ONLY`).
 *
 * A caller that gives no sources (the Ontology Doctor, until #675) keeps the
 * rule of #670: nothing is sent, and the proof is `inconclusive`.
 */
import type { OSIDataset } from '../../osi/types';
import { QUERY_NOT_READ_ONLY } from '../../../sources/dataset-relation';
import { QUERY_DATASET_NOT_SUPPORTED_YET, setDatasetQuery } from '../../../sources/dataset-source';
import type { RunSource } from '../../../sources/run-sources';
import { proposalFromFragment } from '../../../elements/relationship-recheck';
import { proveRelationship } from '../prove-relationship';

const MARKER = 'query_marker_670';
const SQL = `SELECT o.customer_id, SUM(o.amount) AS total FROM public.orders o WHERE o.note <> '${MARKER}' GROUP BY o.customer_id`;
const field = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });

function datasets(query: (d: OSIDataset) => void): OSIDataset[] {
  const totals = { name: 'customer_totals', source: 'x', primary_key: ['customer_id'], fields: [field('customer_id'), field('total')] } as unknown as OSIDataset;
  query(totals);
  return [
    { name: 'customers', source: 'db.public.customers', fields: [field('customer_id'), field('name')] } as unknown as OSIDataset,
    { name: 'orders', source: 'db.public.orders', fields: [field('order_id'), field('customer_id')] } as unknown as OSIDataset,
    totals,
  ];
}

const join = (from: string, to: string) => ({ name: `${from}_to_${to}`, from, to, from_columns: ['customer_id'], to_columns: ['customer_id'] });

async function prove(all: OSIDataset[], from: string, to: string) {
  const runner = { runRelationshipProof: jest.fn(async () => ({ data: { kind: 'uniqueness', rows: 3, distinct: 3 } as any })) };
  const fragment = join(from, to);
  const proof = await proveRelationship(
    proposalFromFragment(fragment.name, 'user', fragment, all),
    { connectionId: 'c', database: 'db', datasets: all, profiles: [] },
    runner,
  );
  return { proof, runner };
}

describe('proveRelationship and query datasets, for a caller without the sources of the model (#670)', () => {
  const marked = () => datasets((d) => setDatasetQuery(d, SQL, ['shop']));
  // As an import or an older write may hold it: the query as the source, and no extension value
  const unmarked = () => datasets((d) => ((d as any).source = SQL));

  it.each([
    ['from a query dataset', marked, 'customer_totals', 'customers'],
    ['to a query dataset', marked, 'orders', 'customer_totals'],
    ['from a query dataset that only its text gives away', unmarked, 'customer_totals', 'customers'],
    ['to a query dataset that only its text gives away', unmarked, 'orders', 'customer_totals'],
  ])('%s: inconclusive, and the runner is never called', async (_name, build, from, to) => {
    const { proof, runner } = await prove(build(), from, to);
    expect(proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: QUERY_DATASET_NOT_SUPPORTED_YET, fullyMatching: false });
    expect(proof.cardinality).toBeUndefined();
    expect(proof.evidence.warehouseQueries).toBe(0);
    expect(runner.runRelationshipProof).not.toHaveBeenCalled();
    expect(JSON.stringify(proof)).not.toContain(MARKER);
  });

  it('two tables next to a query dataset are proven as before, and no statement names the query', async () => {
    const { proof, runner } = await prove(marked(), 'orders', 'customers');
    expect(runner.runRelationshipProof).toHaveBeenCalled();
    expect(proof.reasonCode).not.toBe(QUERY_DATASET_NOT_SUPPORTED_YET);
    const sent = JSON.stringify(runner.runRelationshipProof.mock.calls);
    expect(sent).not.toContain('SELECT');
    expect(sent).not.toContain(MARKER);
  });

  it('a table whose schema is called "with" is a table: its proof runs', async () => {
    const all = datasets((d) => ((d as any).source = 'with.schema.totals'));
    const { proof, runner } = await prove(all, 'customer_totals', 'customers');
    expect(runner.runRelationshipProof).toHaveBeenCalled();
    expect(proof.reasonCode).not.toBe(QUERY_DATASET_NOT_SUPPORTED_YET);
  });
});

describe('proveRelationship over a query dataset, with the sources of the model (#673)', () => {
  const SOURCES: RunSource[] = [{ key: 'shop', connectionId: 'c', databaseName: 'db', dbType: 'postgresql' }];
  const marked = (sql = SQL, keys = ['shop']) => datasets((d) => setDatasetQuery(d, sql, keys));
  const unmarked = () => datasets((d) => ((d as any).source = SQL));

  /** Every key unique, every row matched, and no decoy column of the target holds a key. */
  async function prove(all: OSIDataset[], from: string, to: string, sources: readonly RunSource[] = SOURCES) {
    const runner = {
      runRelationshipProof: jest.fn(async (_c: string, _d: string, request: any) => {
        if (request.kind === 'probe') return { data: { hit: true } };
        if (request.kind === 'containment') {
          const matched = request.to.columns[0] === 'customer_id' ? 3 : 0;
          return { data: { fromRows: 3, fromDistinct: 3, matchedDistinct: matched, orphanRows: 3 - matched } };
        }
        if (request.kind === 'integer_range') return { data: { distinct: 3, span: 300 } };
        return { data: { rows: 3, distinct: 3 } };
      }),
    };
    const fragment = join(from, to);
    const proof = await proveRelationship(
      proposalFromFragment(fragment.name, 'user', fragment, all),
      { connectionId: 'c', database: 'db', datasets: all, profiles: [], sources },
      runner as never,
    );
    const sides = runner.runRelationshipProof.mock.calls.map((c) => c[2]).flatMap((r: any) => (r.from ? [r.from, r.to] : [r]));
    return { proof, runner, sides };
  }

  it.each([
    ['from a query dataset', marked, 'customer_totals', 'customers'],
    ['to a query dataset', marked, 'orders', 'customer_totals'],
    ['from a query dataset that only its text gives away', unmarked, 'customer_totals', 'customers'],
    ['to a query dataset that only its text gives away', unmarked, 'orders', 'customer_totals'],
  ])('%s: proved, and every read of that end carries the dataset and the sources', async (_name, build, from, to) => {
    const { proof, sides } = await prove(build(), from, to);
    expect(proof).toMatchObject({ checkStatus: 'passed' });
    expect(proof.evidence.warehouseQueries).toBeGreaterThan(0);
    const ofQuery = sides.filter((s) => s.table === 'customer_totals');
    expect(ofQuery.length).toBeGreaterThan(0);
    for (const side of ofQuery) {
      // The name of the dataset stands where a table name would, for the evidence only: the statement reads `relation`
      expect(side.schema).toBe('');
      expect(side.relation.dataset.source).toBe(SQL);
      expect(side.relation.sources).toBe(SOURCES);
    }
    for (const side of sides.filter((s) => s.table !== 'customer_totals')) expect(side.relation).toBeUndefined();
    // The proof keeps counts: never the text of the query
    expect(JSON.stringify(proof)).not.toContain(MARKER);
  });

  it('the uniqueness of a query dataset at the "to" end is counted over the query when its key is not the join column', async () => {
    const all = marked();
    (all[2] as any).primary_key = ['total'];
    const { runner } = await prove(all, 'orders', 'customer_totals');
    const uniqueness = runner.runRelationshipProof.mock.calls.map((c) => c[2] as any).filter((r) => r.kind === 'uniqueness');
    expect(uniqueness.length).toBeGreaterThan(0);
    for (const request of uniqueness) expect(request).toMatchObject({ table: 'customer_totals', relation: { dataset: { source: SQL } } });
  });

  it.each([
    ['a write', `DELETE FROM public.orders WHERE note = '${MARKER}'`],
    ['two statements', 'SELECT o.customer_id FROM public.orders o; DROP TABLE public.orders'],
    ['a locking clause', 'SELECT o.customer_id FROM public.orders o FOR UPDATE'],
    ['a denied function', 'SELECT pg_sleep(9) AS customer_id FROM public.orders o'],
    ['a table of no source of the model', 'SELECT o.customer_id FROM elsewhere.public.orders o'],
  ])('a stored query that does not pass the rules (%s): inconclusive with QUERY_NOT_READ_ONLY, and the runner is never called', async (_name, sql) => {
    for (const [from, to] of [['customer_totals', 'customers'], ['orders', 'customer_totals']]) {
      const { proof, runner } = await prove(marked(sql), from, to);
      expect(proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: QUERY_NOT_READ_ONLY, fullyMatching: false });
      expect(proof.evidence.warehouseQueries).toBe(0);
      expect(runner.runRelationshipProof).not.toHaveBeenCalled();
      expect(JSON.stringify(proof)).not.toContain(MARKER);
    }
  });

  it('a query over several sources stays inconclusive and sends nothing (#676)', async () => {
    const two: RunSource[] = [...SOURCES, { key: 'ops', connectionId: 'c2', databaseName: 'ops', dbType: 'postgresql' }];
    // Written for several sources (each table with its source in front): the proof inside one source cannot read it
    const across = `SELECT o.customer_id, SUM(o.amount) AS total FROM shop.public.orders o JOIN ops.public.notes n ON n.id = o.id GROUP BY o.customer_id`;
    const { proof, runner } = await prove(marked(across, ['shop', 'ops']), 'customer_totals', 'customers', two);
    expect(proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: QUERY_DATASET_NOT_SUPPORTED_YET });
    expect(runner.runRelationshipProof).not.toHaveBeenCalled();
    // Not written for them: it does not pass the rules of such a query
    const refused = await prove(marked(SQL, ['shop', 'ops']), 'customer_totals', 'customers', two);
    expect(refused.proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: QUERY_NOT_READ_ONLY });
    expect(refused.runner.runRelationshipProof).not.toHaveBeenCalled();
  });

  it('an engine that runs no dataset query: inconclusive, nothing sent', async () => {
    const { proof, runner } = await prove(marked(), 'customer_totals', 'customers', [{ ...SOURCES[0], dbType: 'mysql' }]);
    expect(proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'unsupported_engine' });
    expect(runner.runRelationshipProof).not.toHaveBeenCalled();
  });

  it('the refusal of the place that builds the statement is inconclusive with the same code, and holds no text', async () => {
    const { DatasetQueryRefusedError } = await import('../../../sources/dataset-relation');
    const all = marked();
    const runner = { runRelationshipProof: jest.fn(async () => { throw new DatasetQueryRefusedError(['write_statement']); }) };
    const fragment = join('customer_totals', 'customers');
    const proof = await proveRelationship(
      proposalFromFragment(fragment.name, 'user', fragment, all),
      { connectionId: 'c', database: 'db', datasets: all, profiles: [], sources: SOURCES },
      runner as never,
    );
    expect(proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: QUERY_NOT_READ_ONLY });
    expect(JSON.stringify(proof)).not.toContain(MARKER);
  });

  it('two tables next to a query dataset are proven as before: their requests are the same with and without sources', async () => {
    const withSources = await prove(marked(), 'orders', 'customers');
    const without = await prove(marked(), 'orders', 'customers', undefined as never);
    expect(withSources.runner.runRelationshipProof.mock.calls).toEqual(without.runner.runRelationshipProof.mock.calls);
    expect(JSON.stringify(withSources.runner.runRelationshipProof.mock.calls)).not.toContain('SELECT');
  });
});
