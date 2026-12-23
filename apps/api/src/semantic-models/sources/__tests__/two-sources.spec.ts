/** #639: the same `schema.table` in two sources is two tables everywhere it matters. */
import { createDiscoverRelationshipsNode, detectJunctionTables } from '../../agent/nodes/discover-relationships';
import { checkMetric, type MetricCheckContext, type ProposedMetric } from '../../agent/metrics/metric-checks';
import { numberCandidates, sanitiseSelection, tableOfDataset } from '../../agent/relationships/relationship-proposals';
import { generateFKCandidates } from '../../agent/utils/naming-heuristics';
import { consistencyFindings } from '../../agent/verify/verify-findings';
import { candidateConflicts, normalizeFragment } from '../../elements/candidate-fragment';
import { extractElements } from '../../elements/element-document';
import { buildGenerationRows } from '../../elements/generation-elements';
import { alignGeneratedNames, mergeRegeneration } from '../../regeneration/merge-regeneration';
import { contextDatasets, limitOutputToScope } from '../../regeneration/regeneration-graph';
import { computeSchemaDrift, modelTables } from '../../regeneration/schema-drift';
import { statedSourceKey, datasetsNotRead } from '../dataset-source';
import { SOURCES, dataset, field, profile, twoSourceDatasets, twoSourceModel } from './two-sources.fixture';

const ends = (c: any) => `${c.fromSource?.sourceKey}:${c.fromTable}.${c.fromColumns[0]}->${c.toSource?.sourceKey}:${c.toTable}.${c.toColumns[0]}`;

describe('elements', () => {
  it('are one per dataset, and identical `source` text in two sources reads as two tables', () => {
    const doc = twoSourceModel();
    doc.semantic_model[0].datasets[2].source = 'erp.public.orders';
    const [a, b] = extractElements(doc).filter((e) => e.kind === 'dataset' && e.key.endsWith('orders'));
    expect([a.key, b.key]).toEqual(['orders', 'ops_orders']);
    expect(a.signature).not.toBe(b.signature);
    const keys = extractElements(doc).map((e) => `${e.kind}:${e.key}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('a change of source key changes the content of the dataset element', () => {
    const before = extractElements(twoSourceModel())[0];
    const doc = twoSourceModel();
    doc.semantic_model[0].datasets[0] = dataset('orders', 'erp.public.orders', 'ops', before.fragment.fields as never, { primary_key: ['id'] });
    expect(extractElements(doc)[0].content).not.toBe(before.content);
  });

  it('take the evidence of their own profile', () => {
    const rows = buildGenerationRows(
      twoSourceModel(),
      [],
      [],
      [profile('ops', 'orders', ['id']), profile('ventas', 'orders', ['id'])],
    );
    const estimate = (key: string) => (rows.find((r) => r.kind === 'dataset' && r.key === key)!.evidence as any).rowCountEstimate;
    expect(estimate('orders')).toBe(100);
    expect(estimate('ops_orders')).toBe(7);
    expect((rows.find((r) => r.kind === 'dataset' && r.key === 'customers')!.evidence as any).rowCountEstimate).toBeUndefined();
  });

  it('a relationship takes the evidence of the candidate of its own source', () => {
    const candidate = (sourceKey: string, confidence: string) =>
      ({
        fromSource: { sourceKey }, toSource: { sourceKey },
        fromSchema: 'public', fromTable: 'orders', fromColumns: ['customer_id'],
        toSchema: 'public', toTable: 'customers', toColumns: ['id'],
        source: 'database_constraint', confidence,
      }) as never;
    const rows = buildGenerationRows(twoSourceModel(), [candidate('ops', 'low'), candidate('ventas', 'high')]);
    const evidence = (key: string) => JSON.stringify(rows.find((r) => r.kind === 'relationship' && r.key === key)!.evidence);
    expect(evidence('orders_customers')).toContain('high');
    expect(evidence('ops_orders_customers')).toContain('low');
  });

  it('the reviewer finds each dataset its own profile', () => {
    const doc = twoSourceModel();
    const all = ['id', 'customer_id', 'amount'];
    const profiles = [
      profile('ventas', 'orders', all),
      profile('ops', 'orders', all),
      profile('ventas', 'customers', ['id', 'name']),
      profile('ops', 'customers', ['id', 'name']),
    ];
    expect(consistencyFindings(doc, profiles).findings).toEqual(consistencyFindings(doc, [...profiles].reverse()).findings);
  });
});

describe('relationship candidates', () => {
  it('are never across sources, and say which source each end is in', () => {
    const found = generateFKCandidates(twoSourceDatasets(), []);
    expect(found.map(ends).sort()).toEqual([
      'ops:orders.customer_id->ops:customers.id',
      'ventas:orders.customer_id->ventas:customers.id',
    ]);
  });

  it('none when the parent table is only in the other source', () => {
    const datasets = twoSourceDatasets().filter((d) => d.name !== 'ops_customers');
    expect(generateFKCandidates(datasets, []).map(ends)).toEqual(['ventas:orders.customer_id->ventas:customers.id']);
  });

  it('are numbered onto the datasets of their own source', () => {
    const datasets = twoSourceDatasets();
    const numbered = numberCandidates(generateFKCandidates(datasets, []), datasets);
    expect(numbered.map((n) => `${n.from}->${n.to}`).sort()).toEqual(['ops_orders->ops_customers', 'orders->customers']);
  });

  it('a candidate that does not say its source is numbered onto none', () => {
    const c = { fromSchema: 'public', fromTable: 'orders', fromColumns: ['customer_id'], toSchema: 'public', toTable: 'customers', toColumns: ['id'] };
    expect(numberCandidates([c as never], twoSourceDatasets())).toEqual([]);
  });

  it('a relationship the model proposes reads the tables of its datasets', () => {
    const datasets = twoSourceDatasets();
    const out = sanitiseSelection(
      { selected_candidate_ids: [], proposed_relationships: [{ from: 'ops_orders', from_columns: ['customer_id'], to: 'ops_customers', to_columns: ['id'] }] } as never,
      [],
      datasets,
    );
    expect(out.relationships).toEqual([expect.objectContaining({ from: 'ops_orders', to: 'ops_customers', fromSchema: 'public', fromTable: 'orders', toTable: 'customers' })]);
    expect(tableOfDataset(datasets[2])).toMatchObject({ schema: 'public', table: 'orders' });
  });

  it('tableOfDataset keeps the text of a source that names no table', () => {
    expect(tableOfDataset({ source: 'select 1' })).toEqual({ schema: '', table: 'select 1' });
    expect(tableOfDataset(undefined, 'named')).toEqual({ schema: '', table: 'named' });
  });
});

describe('declared keys and junctions', () => {
  const run = async (foreignKeys: any[], datasets = twoSourceDatasets()) => {
    const node = createDiscoverRelationshipsNode(
      {} as never,
      'conn-ventas',
      'erp',
      { updateRunProgress: jest.fn() } as never,
      'run-1',
      jest.fn(),
      { proveRelationships: true },
    );
    const out: any = await node({
      connectionId: 'c', databaseName: 'erp', datasets, foreignKeys, tableProfiles: [], runId: 'run-1',
    } as never);
    return out;
  };
  const fk = (sourceKey: string | undefined, column: string, to: string) => ({
    constraintName: `fk_${column}_${to}`,
    ...(sourceKey ? { sourceKey } : {}),
    fromSchema: 'public', fromTable: 'orders', fromColumns: [column],
    toSchema: 'public', toTable: to, toColumns: ['id'],
  });

  it('a declared key joins the tables of the source it was read from', async () => {
    const out = await run([fk('ops', 'customer_id', 'customers')]);
    const declared = out.relationshipCandidates.filter((c: any) => c.source === 'database_constraint');
    expect(declared.map(ends)).toEqual(['ops:orders.customer_id->ops:customers.id']);
    // The naming candidate of the other source stays; that of the same join is not repeated
    expect(out.relationshipCandidates.map(ends).sort()).toEqual([
      'ops:orders.customer_id->ops:customers.id',
      'ventas:orders.customer_id->ventas:customers.id',
    ]);
  });

  it('a declared key that does not say its source is left out, not given to one', async () => {
    const out = await run([fk(undefined, 'customer_id', 'customers')]);
    expect(out.relationshipCandidates.filter((c: any) => c.source === 'database_constraint')).toEqual([]);
  });

  it('a junction table needs two targets in its own source', () => {
    const datasets = [
      dataset('links', 'erp.public.links', 'ventas', [field('a_id'), field('b_id')]),
      dataset('a', 'erp.public.a', 'ventas', [field('id')]),
      dataset('ops_b', 'ops.public.b', 'ops', [field('id')]),
      dataset('ops_links', 'ops.public.links', 'ops', [field('a_id'), field('b_id')]),
      dataset('b', 'erp.public.b', 'ventas', [field('id')]),
    ];
    const c = (sourceKey: string, column: string, to: string) =>
      ({
        fromSource: { sourceKey }, toSource: { sourceKey },
        fromSchema: 'public', fromTable: 'links', fromColumns: [column],
        toSchema: 'public', toTable: to, toColumns: ['id'],
      }) as never;
    // One target per source: neither is a junction
    expect(detectJunctionTables([c('ventas', 'a_id', 'a'), c('ops', 'b_id', 'b')], { datasets } as never)).toEqual([]);
    expect(detectJunctionTables([c('ventas', 'a_id', 'a'), c('ventas', 'b_id', 'b')], { datasets } as never)).toHaveLength(1);
  });
});

describe('metric checks', () => {
  const metric = (expression: string): ProposedMetric => ({ name: 'm', expression, description: 'd', question: 'q?', datasets: [], synonyms: [] });
  const context = (over: Partial<MetricCheckContext> = {}): MetricCheckContext => ({
    datasets: twoSourceDatasets(),
    relationships: [],
    profiles: [],
    ...over,
  });
  const reason = async (expression: string, ctx: MetricCheckContext) =>
    (await checkMetric(metric(expression), ctx, { dryRunEnabled: false, plainAggregate: 'warn' })).reasonCode;

  it('a declared key of one source makes a column a key in that source only', async () => {
    const ctx = context({
      foreignKeys: [{ sourceKey: 'ops', constraintName: 'f', fromSchema: 'public', fromTable: 'orders', fromColumns: ['amount'], toSchema: 'public', toTable: 'customers', toColumns: ['id'] }],
    });
    expect(await reason('SUM(ops_orders.amount)', ctx)).toBe('aggregates_key');
    expect(await reason('SUM(orders.amount)', ctx)).toBe('dry_run_disabled');
  });

  it('a key listed in a profile counts in its own source only', async () => {
    const fks = [{ constraintName: 'f', fromSchema: 'public', fromTable: 'orders', fromColumns: ['amount'], toSchema: 'public', toTable: 'customers', toColumns: ['id'] }];
    const ctx = context({
      profiles: [profile('ventas', 'orders', ['amount'], { foreignKeys: fks as never }), profile('ops', 'orders', ['amount'])],
    });
    expect(await reason('SUM(orders.amount)', ctx)).toBe('aggregates_key');
    expect(await reason('SUM(ops_orders.amount)', ctx)).toBe('dry_run_disabled');
  });

  it('a table name that two sources have does not stand for one of their datasets', async () => {
    const datasets = twoSourceDatasets().map((d) => (d.name === 'orders' ? { ...d, name: 'sales' } : d));
    expect(await reason('SUM(orders.amount)', context({ datasets }))).toBe('column_missing');
    expect(await reason('SUM(sales.amount)', context({ datasets }))).toBe('dry_run_disabled');
  });
});

describe('regeneration', () => {
  const generated = (...datasets: any[]) => ({ semantic_model: [{ name: 'shop', datasets, relationships: [], metrics: [] }] });
  const amount = [field('id'), field('customer_id'), field('amount', 'numeric'), field('note', 'text')];

  it('a generated dataset takes the name of the dataset on its own source’s table', () => {
    const { document } = alignGeneratedNames(twoSourceModel(), generated(dataset('orders', 'ops.public.orders', 'ops', amount)));
    expect(document.semantic_model[0].datasets.map((d: any) => d.name)).toEqual(['ops_orders']);
  });

  it('a new table of a name in use takes schema_, then source key_', () => {
    const current = twoSourceModel();
    const one = alignGeneratedNames(current, generated(dataset('orders', 'ops.sales.orders', 'ops', amount)));
    expect(one.document.semantic_model[0].datasets[0].name).toBe('sales_orders');
    current.semantic_model[0].datasets.push(dataset('sales_orders', 'erp.sales.orders', 'ventas', amount));
    // `ops_orders` is taken too, so a number follows
    const two = alignGeneratedNames(current, generated(dataset('orders', 'ops.sales.orders', 'ops', amount)));
    expect(two.document.semantic_model[0].datasets[0].name).toBe('sales_orders_2');
    // With `ops_orders` free, the source key goes in front
    current.semantic_model[0].datasets = current.semantic_model[0].datasets.filter((d: any) => d.name !== 'ops_orders');
    const three = alignGeneratedNames(current, generated(dataset('orders', 'ops.sales.orders', 'ops', amount)));
    expect(three.document.semantic_model[0].datasets[0].name).toBe('ops_orders');
  });

  it('merge changes the dataset of the generated table only, and keeps its source key', () => {
    const current = twoSourceModel();
    const result = mergeRegeneration({
      current,
      rows: [],
      generated: generated(dataset('orders', 'ops.public.orders', null, amount)),
      scope: { datasets: ['ops_orders'], includeMetrics: false },
    });
    const byName = Object.fromEntries(result.document.semantic_model[0].datasets.map((d: any) => [d.name, d]));
    expect(byName.orders).toEqual(current.semantic_model[0].datasets[0]);
    expect(statedSourceKey(byName.ops_orders)).toBe('ops');
  });

  it('a single-source dataset keeps its source key when the run states none', () => {
    const current = generated(dataset('orders', 'erp.public.orders', 'ventas', [field('id')]));
    const result = mergeRegeneration({
      current,
      rows: [],
      generated: generated(dataset('orders', 'erp.public.orders', null, [field('id'), field('amount')])),
      scope: { datasets: ['orders'], includeMetrics: false },
    });
    const merged = result.document.semantic_model[0].datasets;
    expect(merged.map((d: any) => [d.name, statedSourceKey(d)])).toEqual([['orders', 'ventas']]);
    expect(merged[0].fields.map((f: any) => f.name)).toEqual(['id', 'amount']);
  });

  it('a gone column is flagged from the live columns of the dataset’s own table', () => {
    const current = twoSourceModel();
    const key = (sourceKey: string) => JSON.stringify([sourceKey, '', 'public.orders']);
    const result = mergeRegeneration({
      current,
      rows: [],
      generated: generated(dataset('ops_orders', 'ops.public.orders', 'ops', [field('id'), field('customer_id')])),
      scope: { datasets: ['ops_orders'], includeMetrics: false },
      liveColumns: { [key('ventas')]: ['id', 'customer_id', 'amount'], [key('ops')]: ['id', 'customer_id'] },
    });
    expect(result.columnMissing).toEqual(['ops_orders.amount']);
  });

  const state = (datasets: any[]) =>
    ({ datasets, regeneration: { datasets: datasets.map((d) => d.name), base: twoSourceModel() } }) as never;

  it('a run over one source’s table still has the other source’s table as context', () => {
    const own = [dataset('orders', 'erp.public.orders', 'ventas', amount)];
    expect(contextDatasets(state(own)).map((d) => d.name)).toEqual(['customers', 'ops_orders', 'ops_customers']);
  });

  it('candidates that only touch the other source’s table of that name are cut', () => {
    const own = [dataset('orders', 'erp.public.orders', 'ventas', amount)];
    const all = generateFKCandidates(twoSourceDatasets(), []);
    const out: any = limitOutputToScope('discover_relationships', { relationshipCandidates: all }, state(own));
    expect(out.relationshipCandidates.map(ends)).toEqual(['ventas:orders.customer_id->ventas:customers.id']);
  });
});

describe('candidate conflicts and replacement', () => {
  const candidate = (name: string, source: string, sourceKey: string) => ({
    kind: 'dataset' as const,
    fragment: dataset(name, source, sourceKey, [field('id')]) as never,
  });

  it('the same table in another source is no conflict', () => {
    const model = twoSourceModel();
    model.semantic_model[0].datasets = model.semantic_model[0].datasets.filter((d: any) => d.name !== 'ops_customers');
    model.semantic_model[0].relationships = [];
    // Same text as `customers`, another source
    expect(candidateConflicts(model, candidate('x', 'erp.public.customers', 'ops')).sourceDataset).toBeNull();
    expect(candidateConflicts(model, candidate('x', 'ops.public.customers', 'ops')).sourceDataset).toBeNull();
  });

  it('the same table of the same source is one', () => {
    expect(candidateConflicts(twoSourceModel(), candidate('x', 'ops.public.orders', 'ops')).sourceDataset).toBe('ops_orders');
    expect(candidateConflicts(twoSourceModel(), candidate('x', 'ERP.public.ORDERS', 'ventas')).sourceDataset).toBe('orders');
  });

  it('a dataset replaced without a source key keeps the stored one', () => {
    const stored = twoSourceDatasets()[2] as never;
    const next = normalizeFragment('dataset', { name: 'ops_orders', source: 'ops.public.orders', fields: [] }, stored);
    expect(statedSourceKey(next)).toBe('ops');
  });

  it('a stated key wins over the stored one, and none is invented', () => {
    const stored = twoSourceDatasets()[2] as never;
    expect(statedSourceKey(normalizeFragment('dataset', dataset('o', 'a.b.c', 'ventas', []) as never, stored))).toBe('ventas');
    expect(statedSourceKey(normalizeFragment('dataset', { name: 'o', source: 'a.b.c', fields: [] }, undefined))).toBeNull();
  });
});

describe('drift of the first source', () => {
  const model = twoSourceModel();
  const notRead = datasetsNotRead(model.semantic_model[0].datasets, SOURCES);
  const columns = (...names: string[]) => ({ status: 'checked' as const, items: names.map((n) => ({ name: n, dataType: 'integer' })) });
  const drift = computeSchemaDrift(model, {
    schemas: new Map([['public', { status: 'checked', items: [{ name: 'customers' }] } as never]]),
    columns: new Map([['public.customers', columns('id', 'name') as never]]),
    notRead,
  });

  it('reads no dataset of the other source', () => {
    expect([...notRead].sort()).toEqual(['ops_customers', 'ops_orders']);
    expect(modelTables(model, notRead).map((t) => t.dataset)).toEqual(['orders', 'customers']);
  });

  it('lists them as inconclusive `other_source`, never as removed or changed', () => {
    expect(drift.inconclusiveTables).toEqual([
      { dataset: 'ops_orders', table: 'public.orders', reasonCode: 'other_source' },
      { dataset: 'ops_customers', table: 'public.customers', reasonCode: 'other_source' },
    ]);
    // `orders` of the first source is gone; that of the other is not said to be
    expect(drift.removedTables).toEqual([{ dataset: 'orders', table: 'public.orders' }]);
    expect(JSON.stringify([drift.removedColumns, drift.changedTypes, drift.newColumns])).not.toContain('ops_');
  });
});
