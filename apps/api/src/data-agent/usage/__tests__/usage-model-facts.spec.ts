/** QU.3 (#1054): what a usage record reads of the semantic model, and how long it is kept. */
import { Logger } from '@nestjs/common';
import type { ModelSource } from '../../../semantic-models/sources/source-rows';
import { USAGE_FACTS_MAX, USAGE_FACTS_TTL_MS, usageModelFacts, UsageModelFactsReader } from '../usage-model-facts';

const field = (name: string, expression = name, isTime = false) => ({
  name,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] },
  ...(isTime ? { dimension: { is_time: true } } : {}),
});
const doc = (datasets: unknown[]) => ({ semantic_model: [{ name: 'm', datasets }] });
const source = (key: string, dbType: string): ModelSource => ({ key, connectionId: `id-${key}`, connectionName: key, dbType, databaseName: key });

describe('usageModelFacts', () => {
  const orders = {
    name: 'orders',
    source: 'shop.public.orders',
    fields: [
      field('Ordered', 'order_date', true),
      field('total', 'quantity * price'),
      field('status'),
      field('state_copy', 'status'),
    ],
  };

  it('maps bare columns to fields, leaves expressions out and lists time fields', () => {
    const facts = usageModelFacts(doc([orders]), [source('shop', 'postgresql')])!;
    expect([...facts.columns]).toEqual([
      ['orders.order_date', 'orders.Ordered'],
      // Of two fields on one column, the one named like it
      ['orders.status', 'orders.status'],
    ]);
    expect([...facts.timeFields]).toEqual(['orders.Ordered']);
    expect(facts.databaseTypes.common).toBe('postgresql');
  });

  it('lists the relationships of a pair of datasets that has several', () => {
    const rel = (name: string, from: string, to: string) => ({ name, from, to, from_columns: [`${name}_id`], to_columns: ['id'] });
    const model = doc([orders, { name: 'customers' }, { name: 'stores' }]);
    Object.assign(model.semantic_model[0], {
      relationships: [rel('order_customer', 'orders', 'customers'), rel('last_order', 'customers', 'orders'), rel('order_store', 'orders', 'stores')],
    });
    expect([...usageModelFacts(model, [])!.pairedRelationships].sort()).toEqual(['last_order', 'order_customer']);
  });

  it('lists the datasets each metric names', () => {
    const metric = (name: string, expression: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] } });
    const model = doc([orders, { name: 'customers' }]);
    Object.assign(model.semantic_model[0], { metrics: [metric('paid', "SUM(CASE WHEN customers.vip THEN orders.total END)"), metric('rows', 'COUNT(*)')] });
    expect([...usageModelFacts(model, [])!.metricDatasets].map(([name, d]) => [name, [...d].sort()])).toEqual([['paid', ['customers', 'orders']], ['rows', []]]);
  });

  it('has no common database type over several kinds, and keys each source', () => {
    const facts = usageModelFacts(
      doc([{ name: 'orders', source: 'shop.public.orders' }, { name: 'tickets', source: 'help.dbo.tickets' }]),
      [source('shop', 'postgresql'), source('help', 'sqlserver')],
    )!;
    expect(facts.databaseTypes.common).toBeNull();
    expect(facts.databaseTypes.bySourceKey).toMatchObject({ shop: 'postgresql', help: 'sqlserver' });
    expect(facts.datasets.map((d) => d.sourceKey)).toEqual(['shop', 'help']);
  });

  it('keeps no query text of a query dataset', () => {
    const query = { name: 'q', source: "SELECT 'MARKER' AS a FROM public.orders", fields: [field('a')] };
    const facts = usageModelFacts(doc([query]), [source('shop', 'postgresql')])!;
    expect(facts.datasets[0]).toMatchObject({ source: '', sourceKind: 'query' });
    expect(JSON.stringify(facts.datasets)).not.toContain('MARKER');
  });

  it('is null without a dataset', () => {
    expect(usageModelFacts(doc([]), [])).toBeNull();
    expect(usageModelFacts(null, [])).toBeNull();
  });
});

describe('UsageModelFactsReader', () => {
  let version: number;
  const prisma = {
    // The model of ontology X is model X
    ontology: { findUnique: jest.fn(async ({ where }: any) => ({ semanticModel: { id: where.id, modelVersion: version } })) },
    semanticModel: {
      findUnique: jest.fn(async () => ({ model: doc([{ name: 'orders', source: 'shop.public.orders' }]), modelVersion: version, sources: [] })),
    },
  };
  const loads = () => prisma.semanticModel.findUnique.mock.calls.length;
  let reader: UsageModelFactsReader;

  beforeEach(() => {
    jest.useFakeTimers({ now: 0 });
    jest.clearAllMocks();
    version = 1;
    reader = new UsageModelFactsReader(prisma as never);
  });
  afterEach(() => jest.useRealTimers());

  it('reads the model once within 5 minutes and again after', async () => {
    const first = await reader.factsOf('o1');
    jest.advanceTimersByTime(USAGE_FACTS_TTL_MS - 1);
    expect(await reader.factsOf('o1')).toBe(first);
    expect(loads()).toBe(1);
    jest.advanceTimersByTime(1);
    await reader.factsOf('o1');
    expect(loads()).toBe(2);
  });

  it('reads again at once for a new model version', async () => {
    await reader.factsOf('o1');
    version = 2;
    await reader.factsOf('o1');
    await reader.factsOf('o1');
    expect(loads()).toBe(2);
  });

  it('keeps at most the bound, dropping the one read longest ago', async () => {
    for (let i = 0; i < USAGE_FACTS_MAX; i++) await reader.factsOf(`o${i}`);
    await reader.factsOf('o0');
    await reader.factsOf('one-more');
    const before = loads();
    await reader.factsOf('o0');
    expect(loads()).toBe(before);
    await reader.factsOf('o1');
    expect(loads()).toBe(before + 1);
  });

  it('has empty label facts when the model cannot be read', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    prisma.ontology.findUnique.mockRejectedValueOnce(new Error('SECRET'));
    expect(await reader.labelFacts('o1')).toEqual({ pairedRelationships: new Set(), metricDatasets: new Map() });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('SECRET');
    warn.mockRestore();
  });

  it('is null for an ontology that is gone', async () => {
    prisma.ontology.findUnique.mockResolvedValueOnce(null as never);
    await expect(reader.factsOf('gone')).resolves.toBeNull();
    expect(loads()).toBe(0);
  });
});
