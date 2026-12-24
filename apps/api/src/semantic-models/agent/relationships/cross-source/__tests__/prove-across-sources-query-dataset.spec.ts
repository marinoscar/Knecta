/**
 * #670 with #645: a proof with a query dataset at either end sends nothing to
 * a warehouse and is `inconclusive`, also when the two datasets are in
 * different connections, until #673 reads a query dataset as a relation.
 */
import type { OSIDataset } from '../../../osi/types';
import { proposalFromFragment } from '../../../../elements/relationship-recheck';
import { QUERY_DATASET_NOT_SUPPORTED_YET, setDatasetQuery } from '../../../../sources/dataset-source';
import { proveAcrossSources } from '../prove-across-sources';
import { proveBetween } from '../prove-between';
import { AT, SOURCES } from './duck-warehouse';

const MARKER = 'query_marker_670_645';
const SQL = `SELECT o.customer_id, SUM(o.amount) AS total FROM public.orders o WHERE o.note <> '${MARKER}' GROUP BY o.customer_id`;
const field = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });

function datasets(): OSIDataset[] {
  const totals = { name: 'customer_totals', source: 'x', primary_key: ['customer_id'], fields: [field('customer_id'), field('total')] } as unknown as OSIDataset;
  setDatasetQuery(totals, SQL, [SOURCES[0].key]);
  const customers = { name: 'customers', source: `${AT.to.database}.public.customers`, fields: [field('customer_id')] } as unknown as OSIDataset;
  return [totals, customers];
}

/** A runner on which every method counts as a warehouse call. */
function runner() {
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

describe('cross-source proofs and query datasets (#670, #645)', () => {
  it.each([
    ['from a query dataset', 'customer_totals', 'customers'],
    ['to a query dataset', 'customers', 'customer_totals'],
  ])('proveAcrossSources %s: inconclusive, and the runner is never called', async (_name, from, to) => {
    const all = datasets();
    const { proxy, calls } = runner();
    const fragment = { name: 'j', from, to, from_columns: ['customer_id'], to_columns: ['customer_id'] };
    const proof = await proveAcrossSources(proposalFromFragment('j', 'user', fragment, all), AT, { datasets: all, profiles: [], sampleKeys: 5000 }, proxy);
    expect(proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: QUERY_DATASET_NOT_SUPPORTED_YET });
    expect(calls).toEqual([]);
    expect(JSON.stringify(proof)).not.toContain(MARKER);
  });

  it.each([
    ['from a query dataset', 'customer_totals', 'customers'],
    ['to a query dataset', 'customers', 'customer_totals'],
  ])('proveBetween %s, the other end in another connection: inconclusive, and the runner is never called', async (_name, from, to) => {
    const all = datasets();
    const { proxy, calls } = runner();
    const fragment = { name: 'j', from, to, from_columns: ['customer_id'], to_columns: ['customer_id'] };
    const proof = await proveBetween(proposalFromFragment('j', 'user', fragment, all), SOURCES, { datasets: all, profiles: [], sampleKeys: 5000 }, proxy);
    expect(proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: QUERY_DATASET_NOT_SUPPORTED_YET });
    expect(proof.evidence.warehouseQueries).toBe(0);
    expect(calls).toEqual([]);
    expect(JSON.stringify(proof)).not.toContain(MARKER);
  });
});
