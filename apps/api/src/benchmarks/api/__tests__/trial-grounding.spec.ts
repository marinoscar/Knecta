import { joinPathOf, trialGrounding } from '../trial-grounding';

const REF = 'SELECT c.region, SUM(o.amount) FROM knecta_bench.orders o JOIN knecta_bench.customers c ON o.customer_id = c.id GROUP BY 1';

const edge = (relationshipName: string, fromDataset: string, toDataset: string) => ({
  relationshipName,
  fromDataset,
  toDataset,
  fromColumns: ['x'],
  toColumns: ['y'],
});

describe('trialGrounding (BM.27)', () => {
  it('pack datasets from discovery, needed ones marked by name or source table', () => {
    const g = trialGrounding(
      {
        datasetsUsed: ['Orders', 'Customers', 'Products'],
        discovery: {
          packDatasets: [
            { name: 'Orders', source: 'knecta_bench.orders', role: 'candidate', trimmed: false },
            { name: 'customers', source: 'other.cust_table', role: 'bridge', trimmed: false },
            { name: 'Products', source: 'knecta_bench.products', role: 'candidate', trimmed: true },
          ],
        },
        joinPlan: {
          version: 2,
          relevantDatasets: [],
          joinPaths: [],
          notes: '',
          steps: [
            { stepId: 1, status: 'ok', tree: { datasets: ['Orders', 'customers'], bridgeDatasets: [], edges: [edge('orders_customer', 'Orders', 'customers')] }, alternatives: [] },
            { stepId: 2, status: 'ok', tree: { datasets: ['Orders', 'customers'], bridgeDatasets: [], edges: [edge('orders_customer', 'Orders', 'customers')] }, alternatives: [] },
          ],
        },
      },
      REF,
    );
    expect(g).toEqual({
      datasets: [
        { name: 'Orders', needed: true },
        { name: 'customers', needed: true },
        { name: 'Products', needed: false },
      ],
      neededKnown: true,
      joinPath: [{ from: 'Orders', to: 'customers', relationship: 'orders_customer' }],
    });
  });

  it('falls back to datasetsUsed names; joinPath null when no join plan was recorded', () => {
    expect(trialGrounding({ datasetsUsed: ['orders', 'products'] }, REF)).toEqual({
      datasets: [
        { name: 'orders', needed: true },
        { name: 'products', needed: false },
      ],
      neededKnown: true,
      joinPath: null,
    });
  });

  it('no reference SQL: nothing marked as needed, neededKnown false', () => {
    const g = trialGrounding({ datasetsUsed: ['orders'] }, undefined);
    expect(g).toEqual({ datasets: [{ name: 'orders', needed: false }], neededKnown: false, joinPath: null });
  });

  it('null when nothing was recorded', () => {
    expect(trialGrounding(null, REF)).toBeNull();
    expect(trialGrounding(undefined, REF)).toBeNull();
    expect(trialGrounding('text', REF)).toBeNull();
    expect(trialGrounding({ toolCalls: [] }, REF)).toBeNull();
  });

  it('carries no value from the metadata (names only)', () => {
    const g = trialGrounding(
      {
        datasetsUsed: ['orders'],
        stepResults: [{ rows: [['secret-value']] }],
        joinPlan: { relevantDatasets: [{ name: 'orders', description: '', source: 'orders', yaml: 'sample: secret-value' }], joinPaths: [], notes: '' },
      },
      REF,
    );
    expect(JSON.stringify(g)).not.toContain('secret-value');
  });
});

describe('joinPathOf', () => {
  it('single-dataset steps give an empty path', () => {
    expect(joinPathOf({ steps: [{ stepId: 1, status: 'single', tree: null, alternatives: [] }] })).toEqual([]);
  });

  it('an ambiguous step keeps the alternatives edges the SQL Builder used', () => {
    expect(
      joinPathOf({
        steps: [
          {
            stepId: 1,
            status: 'ambiguous',
            tree: null,
            alternatives: [
              { datasets: [], bridgeDatasets: [], edges: [edge('a', 'X', 'Y')] },
              { datasets: [], bridgeDatasets: [], edges: [edge('b', 'X', 'Z')] },
            ],
            relationshipsUsed: ['b'],
          },
          { stepId: 2, status: 'ambiguous', tree: null, alternatives: [{ datasets: [], bridgeDatasets: [], edges: [edge('c', 'P', 'Q')] }] },
        ],
      }),
    ).toEqual([{ from: 'X', to: 'Z', relationship: 'b' }]);
  });

  it('version 1 plans: edges of joinPaths', () => {
    expect(joinPathOf({ joinPaths: [{ datasets: ['X', 'Y'], edges: [edge('a', 'X', 'Y')] }] })).toEqual([
      { from: 'X', to: 'Y', relationship: 'a' },
    ]);
  });

  it('null for a missing or malformed plan', () => {
    expect(joinPathOf(undefined)).toBeNull();
    expect(joinPathOf(null)).toBeNull();
    expect(joinPathOf({ notes: 'x' })).toBeNull();
    // A grounding error stores an empty plan
    expect(joinPathOf({ version: 2, relevantDatasets: [], joinPaths: [], notes: 'Grounding error: x', steps: [] })).toBeNull();
  });
});
