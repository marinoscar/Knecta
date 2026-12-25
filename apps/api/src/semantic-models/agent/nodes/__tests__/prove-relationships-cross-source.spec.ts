/**
 * #676: the proof step of a generation run with a dataset whose query reads
 * several sources. The step proves inside one connection; such a dataset is on
 * none, so a relationship with it is `inconclusive` with
 * `QUERY_DATASET_NOT_SUPPORTED_YET`, no statement is sent for it, and it is
 * never `passed` or silently unchecked. (The recheck and the check of an
 * element prove it on sampled keys, `proveBetween`.)
 */
import { NO_PROGRESS } from '../../run-progress';
import { setDatasetQuery } from '../../../sources/dataset-source';
import { dataset, field, twoSourceDatasets } from '../../../sources/__tests__/two-sources.fixture';
import type { ProposedRelationship } from '../../relationships/relationship-proposals';
import { createProveRelationshipsNode } from '../prove-relationships';

const SOURCES = [
  { key: 'ventas', connectionId: 'conn-ventas', databaseName: 'erp', dbType: 'postgresql' },
  { key: 'ops', connectionId: 'conn-ops', databaseName: 'ops', dbType: 'postgresql' },
];

function across(): any {
  const d: any = dataset('order_customers', 'placeholder', null, [field('id'), field('customer_id')], { primary_key: ['id'] });
  setDatasetQuery(d, 'SELECT o.id, o.customer_id FROM ventas.public.orders o JOIN ops.public.customers c ON c.id = o.customer_id', ['ventas', 'ops']);
  return d;
}
const proposal = (name: string, from: string, to: string): ProposedRelationship => ({
  id: name,
  name,
  from,
  to,
  fromColumns: ['customer_id'],
  toColumns: ['id'],
  fromSchema: 'public',
  fromTable: from,
  toSchema: 'public',
  toTable: to,
  origin: 'inferred',
  nameEvidence: true,
});

async function run(proposals: ProposedRelationship[]) {
  const runner = { runRelationshipProof: jest.fn(async () => { throw new Error('no statement is expected'); }) };
  const events: any[] = [];
  const node = createProveRelationshipsNode(runner as any, NO_PROGRESS, 'run-1', (e) => events.push(e), { enabled: true });
  const out = await node({
    datasets: [...twoSourceDatasets(), across()],
    relationshipProposals: proposals,
    tableProfiles: [],
    sources: SOURCES,
    selectedTables: [],
    failedTables: [],
    tokensUsed: 0,
  } as any);
  return { out, runner, events };
}

describe('prove_relationships with a dataset over several sources (#676)', () => {
  it('a relationship from it or to it is inconclusive with the reason, and no statement is sent', async () => {
    const { out, runner, events } = await run([proposal('across_to_customers', 'order_customers', 'customers'), proposal('orders_to_across', 'orders', 'order_customers')]);

    expect(runner.runRelationshipProof).not.toHaveBeenCalled();
    expect(out.relationshipOutcomes.map((o: any) => [o.key, o.checkStatus, o.reasonCode])).toEqual([
      ['across_to_customers', 'inconclusive', 'QUERY_DATASET_NOT_SUPPORTED_YET'],
      ['orders_to_across', 'inconclusive', 'QUERY_DATASET_NOT_SUPPORTED_YET'],
    ]);
    expect(out.relationshipDetail.checks).toMatchObject({ passed: 0, failed: 0, inconclusive: 2 });
    // Said in the progress of the run, by name and code only
    expect(events.filter((e) => e.type === 'text').map((e) => e.content)).toEqual(expect.arrayContaining([expect.stringContaining('across_to_customers: inconclusive (QUERY_DATASET_NOT_SUPPORTED_YET)')]));
    expect(JSON.stringify([out.relationshipOutcomes, events])).not.toMatch(/select/i);
  });
});
