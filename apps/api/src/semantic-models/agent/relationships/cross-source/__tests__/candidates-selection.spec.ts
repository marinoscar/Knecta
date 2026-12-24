/** Which pairs across connections are proven, and in what order (#645, design record 12.1). */
import { codeCandidates, sourceDatasets } from '../candidates';
import { CrossSourceSelectionSchema, selectCandidates } from '../selection';
import { SOURCES, Table, column, datasetOf, profileOf, range } from './duck-warehouse';

const table = (side: 'a' | 'b', name: string, columns: string[], key?: string): Table => ({
  side,
  name,
  columns: columns.map((c) => column(c, 'text', range(30, (i) => `${c}-${i}`), { isKey: c === key })),
});

const TABLES = [
  table('a', 'orders', ['order_ref', 'customer_code', 'product_sku', 'status', 'name', 'legacy_number'], 'order_ref'),
  table('b', 'customers', ['customer_code', 'account_number', 'status', 'name'], 'customer_code'),
  table('b', 'products', ['product_sku', 'name'], 'product_sku'),
];

const datasets = (profiled: Table[] = TABLES) => sourceDatasets(TABLES.map(datasetOf), profiled.map(profileOf), SOURCES);
const pairOf = (c: { from: string; fromColumns: string[]; to: string; toColumns: string[] }) =>
  `${c.from}.${c.fromColumns.join('+')}>${c.to}.${c.toColumns.join('+')}`;

const CUSTOMER = 'orders.customer_code>customers.customer_code';
const PRODUCT = 'orders.product_sku>products.product_sku';
const pair = (from: string, fromColumn: string, to: string, toColumn: string) => ({ from, from_columns: [fromColumn], to, to_columns: [toColumn] });
const answer = (values: Record<string, unknown>) => CrossSourceSelectionSchema.parse(values);
const select = (values: Record<string, unknown>, context: string | null, max = 40) =>
  selectCandidates(answer(values), codeCandidates(datasets()), { datasets: datasets(), context, max });

describe('candidates of code', () => {
  it('pairs a field with a key of the other source, and never by a generic name', () => {
    expect(codeCandidates(datasets()).map(pairOf).sort()).toEqual([CUSTOMER, PRODUCT]);
  });

  it('needs one side in the run when a part is regenerated', () => {
    expect(codeCandidates(datasets([TABLES[0]])).map(pairOf).sort()).toEqual([CUSTOMER, PRODUCT]);
    expect(codeCandidates(datasets([TABLES[2]])).map(pairOf)).toEqual([PRODUCT]);
    expect(codeCandidates(datasets([]))).toEqual([]);
  });
});

describe('selectCandidates', () => {
  const link = pair('orders', 'legacy_number', 'customers', 'account_number');
  const context = 'orders.legacy_number is the same code as the account_number of customers.';

  it('takes what a person linked first, then the code, then the model', () => {
    const result = select({ context_links: [link], proposed_relationships: [pair('orders', 'order_ref', 'products', 'product_sku')] }, context);
    expect(result.candidates.map((c) => [pairOf(c), c.source ?? c.origin])).toEqual([
      ['orders.legacy_number>customers.account_number', 'context_link'],
      [expect.any(String), 'naming_pattern'],
      [expect.any(String), 'naming_pattern'],
      ['orders.order_ref>products.product_sku', 'model_suggested'],
    ]);
  });

  it('counts a link that the context does not name as a proposal of the model', () => {
    const result = select({ context_links: [link] }, 'Orders are placed by clients.');
    const found = result.candidates.find((c) => c.to === 'customers' && c.toColumns[0] === 'account_number')!;
    expect(found).toMatchObject({ origin: 'model_suggested', score: 0 });
    expect(found.source).toBeUndefined();
  });

  it('ignores links and exclusions when there is no context', () => {
    const result = select({ context_links: [link], context_exclusions: [pair('orders', 'customer_code', 'customers', 'customer_code')] }, null);
    expect(result.candidates.map(pairOf).sort()).toEqual([CUSTOMER, PRODUCT]);
    expect(result.excluded).toEqual([]);
  });

  it.each([
    ['of a pair', pair('orders', 'customer_code', 'customers', 'customer_code')],
    ['written the other way round', pair('customers', 'customer_code', 'orders', 'customer_code')],
    ['of two datasets as a whole', { from: 'orders', to: 'customers' }],
  ])('takes out what the context says differs: exclusion %s', (_name, exclusion) => {
    const result = select({ context_exclusions: [exclusion] }, 'The ids do not match.');
    expect(result.candidates.map(pairOf)).toEqual([PRODUCT]);
    expect(result.excluded).toEqual([expect.objectContaining({ from: 'orders', to: 'customers', reasonCode: 'excluded_by_context' })]);
  });

  it('puts an exclusion above a link', () => {
    const result = select({ context_links: [link], context_exclusions: [link] }, context);
    expect(result.candidates.map(pairOf)).not.toContain('orders.legacy_number>customers.account_number');
    expect(result.excluded).toHaveLength(1);
  });

  it('keeps the first of the limit and counts the rest', () => {
    const result = select({ context_links: [link] }, context, 1);
    expect(result.candidates.map(pairOf)).toEqual(['orders.legacy_number>customers.account_number']);
    expect(result.overLimit).toBe(2);
  });

  it('drops pairs with a name that does not exist or inside one source, and never proves a pair twice', () => {
    const result = select(
      {
        proposed_relationships: [
          pair('orders', 'nope', 'customers', 'customer_code'),
          pair('customers', 'customer_code', 'products', 'product_sku'),
          pair('ORDERS', 'CUSTOMER_CODE', 'Customers', 'customer_code'),
        ],
      },
      null,
    );
    expect(result.dropped).toBe(2);
    expect(result.candidates.map(pairOf).sort()).toEqual([CUSTOMER, PRODUCT]);
  });

  it('turns a proposal round so that the key is the target', () => {
    const result = select({ proposed_relationships: [pair('customers', 'customer_code', 'orders', 'legacy_number')] }, null);
    expect(result.candidates.map(pairOf)).toContain('orders.legacy_number>customers.customer_code');
  });
});
