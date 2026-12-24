/**
 * #670: the relationship proof names tables. Until #673 reads a query dataset
 * as a relation, a proof with one at either end sends nothing to the
 * warehouse and is `inconclusive`, whoever calls it: generation, "Run the
 * proof again", the check of a candidate, the Ontology Doctor.
 */
import type { OSIDataset } from '../../osi/types';
import { QUERY_DATASET_NOT_SUPPORTED_YET, setDatasetQuery } from '../../../sources/dataset-source';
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

describe('proveRelationship and query datasets (#670)', () => {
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
