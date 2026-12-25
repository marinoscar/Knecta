import type { ContextPack, ContextPackDataset, ContextPackMetric } from '../../../../ontologies/grounding/grounding.types';
import { createInvestigationBudget } from './investigation-budget';
import { RETRIEVE_RESULT_MAX_CHARS, WORKING_PACK_MAX_DATASETS, mergePacks, renderRetrieval, withJoins } from './pack-view';

const field = (name: string, extra = '') => `  - name: ${name}\n    expression: { dialects: [{ dialect: ANSI_SQL, expression: ${name} }] }\n    ai_context: { data_type: integer }\n${extra}`;
const dataset = (name: string, fields: string[] = ['id'], over: Partial<ContextPackDataset> = {}): ContextPackDataset => ({
  name,
  source: `shop.public.${name}`,
  description: `About ${name}`,
  yaml: `name: ${name}\nprimary_key: [id]\nfields:\n${fields.map((f) => field(f)).join('')}`,
  role: 'candidate',
  matchedFields: [],
  score: 1,
  reasons: ['retrieved'],
  trimmed: false,
  ...over,
});
const metric = (name: string, datasets: string[], matched = true): ContextPackMetric => ({
  name, description: '', expressions: {}, synonyms: [], aiContext: '', datasets, unresolved: false, expression: `SUM(${datasets[0]}.x)`, matched,
});
const pack = (datasets: ContextPackDataset[], over: Partial<ContextPack> = {}): ContextPack =>
  ({ ontologyId: 'ont', datasets, joins: { status: 'single' }, relationships: [], metrics: [], valueMatches: [], warnings: [], ...over }) as unknown as ContextPack;
const edge = (name: string, from: string, to: string) => ({ relationshipName: name, fromDataset: from, toDataset: to, fromColumns: ['a_id'], toColumns: ['id'] });
const payloadOf = (text: string) => JSON.parse(text.split('\n')[2]);

describe('mergePacks (#858)', () => {
  it('keeps what both packs hold', () => {
    const working = pack([dataset('orders')], { metrics: [metric('Revenue', ['orders'])], valueMatches: [{ phrase: 'eu', dataset: 'orders', field: 'region', value: 'EU', matchType: 'exact' }] });
    const found = pack([dataset('orders', ['id'], { reasons: ['dependency'], score: 0 }), dataset('stores')], {
      metrics: [metric('Store count', ['stores'])],
      relationships: [edge('orders_stores', 'orders', 'stores')],
      valueMatches: [{ phrase: 'main', dataset: 'stores', field: 'name', value: 'Main', matchType: 'exact' }],
      concepts: [{ name: 'Store', displayName: null, description: 'A shop', synonyms: [], status: 'mapped', mapsTo: ['stores'], matchedBy: 'lexical' }],
    });
    const m = mergePacks(working, found);
    expect(m.pack.datasets.map((d) => d.name)).toEqual(['orders', 'stores']);
    expect(m.pack.datasets[0].reasons).toEqual(['retrieved']);
    expect(m.pack.metrics.map((x) => x.name)).toEqual(['Revenue', 'Store count']);
    expect(m.pack.valueMatches.map((v) => v.value)).toEqual(['EU', 'Main']);
    expect(m.pack.relationships).toHaveLength(1);
    expect(m).toMatchObject({ datasetsAdded: ['stores'], metricsAdded: ['Store count'], conceptsAdded: ['Store'], dropped: [] });
    expect(working.datasets).toHaveLength(1);
  });

  it('keeps the richer schema of a dataset, and adds fields that only the other trimmed one has', () => {
    const trimmed = dataset('orders', ['id', 'amount'], { trimmed: true });
    const whole = mergePacks(pack([trimmed]), pack([dataset('orders', ['id', 'amount', 'status'])]));
    expect(whole.pack.datasets[0].trimmed).toBe(false);
    expect(whole.fieldsAdded).toEqual([{ dataset: 'orders', fields: ['status'] }]);

    const both = mergePacks(pack([trimmed]), pack([dataset('orders', ['id', 'status'], { trimmed: true })]));
    expect(both.pack.datasets[0].yaml).toMatch(/amount[\s\S]*status/);
    expect(both.pack.datasets[0].trimmed).toBe(true);

    // A whole schema is never replaced by a trimmed one
    const held = mergePacks(pack([dataset('orders', ['id', 'amount', 'status'])]), pack([trimmed]));
    expect(held.pack.datasets[0].trimmed).toBe(false);
    expect(held.fieldsAdded).toEqual([]);
  });

  it('holds at most 16 datasets: the oldest unused go first, with what reads them', () => {
    const names = Array.from({ length: WORKING_PACK_MAX_DATASETS }, (_, i) => `d${i}`);
    const working = pack(names.map((n) => dataset(n)), { metrics: [metric('M1', ['d1'])], relationships: [edge('r', 'd1', 'd2')] });
    const m = mergePacks(working, pack([dataset('new1'), dataset('new2')]), { used: new Set(['d0']) });
    expect(m.dropped).toEqual(['d1', 'd2']);
    expect(m.pack.datasets).toHaveLength(WORKING_PACK_MAX_DATASETS);
    expect(m.pack.datasets.map((d) => d.name)).toEqual(expect.arrayContaining(['d0', 'new1', 'new2']));
    expect(m.pack.metrics).toEqual([]);
    expect(m.pack.relationships).toEqual([]);
  });

  it('with every held dataset in use, the last new one does not fit', () => {
    const names = Array.from({ length: 15 }, (_, i) => `d${i}`);
    const m = mergePacks(pack(names.map((n) => dataset(n))), pack([dataset('new1'), dataset('new2')]), { used: new Set(names) });
    expect(m.dropped).toEqual(['new2']);
    expect(m.datasetsAdded).toEqual(['new1']);
  });

  it('withJoins puts the resolution in the pack', () => {
    const p = pack([dataset('a'), dataset('b')]);
    expect(withJoins(p, null).joins).toEqual({ status: 'single' });
    expect(withJoins(p, { status: 'not_connected', disconnected: [['a', 'b']] }).joins).toEqual({ status: 'not_connected', disconnected: [['a', 'b']] });
  });
});

describe('renderRetrieval (#858)', () => {
  it('shows new datasets with their fields, metrics, values and join paths', () => {
    const working = pack([dataset('orders')]);
    const found = pack([dataset('orders'), dataset('stores', ['id', 'region'], { matchedFields: ['region'] })], {
      metrics: [metric('Store count', ['stores'])],
      relationships: [edge('orders_stores', 'orders', 'stores'), { ...edge('far', 'orders', 'stores'), crossSource: true as const, usable: true }],
      valueMatches: [{ phrase: 'eu', dataset: 'stores', field: 'region', value: 'EU', matchType: 'exact' }],
    });
    const { text, nothingNew } = renderRetrieval(mergePacks(working, found), found);
    const p = payloadOf(text);
    expect(nothingNew).toBe(false);
    expect(p.datasets).toEqual([
      { name: 'stores', source: 'shop.public.stores', description: 'About stores', primaryKey: ['id'], fields: [{ name: 'region', type: 'integer' }, { name: 'id', type: 'integer' }] },
    ]);
    expect(p.metrics).toEqual([{ name: 'Store count', definition: 'SUM(stores.x)', datasets: ['stores'] }]);
    expect(p.valueMatches).toEqual([{ field: 'stores.region', value: 'EU' }]);
    expect(p.joinPaths.map((j: { relationship: string; usable: boolean }) => [j.relationship, j.usable])).toEqual([['orders_stores', true], ['far', false]]);
  });

  it('says that nothing is new, and still shows the field that matched', () => {
    const p = pack([dataset('orders', ['id', 'status'])]);
    const found = pack([dataset('orders', ['id', 'status'], { matchedFields: ['status'] })]);
    const view = renderRetrieval(mergePacks(p, found), found);
    expect(view.nothingNew).toBe(true);
    expect(payloadOf(view.text)).toMatchObject({ nothingNew: true, datasets: [], knownDatasets: [{ name: 'orders', fields: [{ name: 'status' }] }] });
  });

  it('stays under 8,000 characters, and cuts what was asked for last', () => {
    const wide = Array.from({ length: 6 }, (_, i) => dataset(`wide${i}`, Array.from({ length: 120 }, (_x, k) => `field_number_${k}`)));
    const found = pack(wide, { metrics: Array.from({ length: 30 }, (_, i) => metric(`Metric ${i}`, ['wide0'])) });
    const view = renderRetrieval(mergePacks(pack([]), found), found, 'measure');
    expect(view.text.length).toBeLessThanOrEqual(RETRIEVE_RESULT_MAX_CHARS);
    const p = payloadOf(view.text);
    expect(p.truncated).toBe(true);
    expect(p.metrics).toHaveLength(30);
    expect(p.datasets).toHaveLength(6);
    expect(p.datasets[0].fieldsLeftOut).toBe(true);
  });

  it('names a query dataset by its tables, never by a source', () => {
    const found = pack([dataset('recent', ['id'], { source: '', sourceKind: 'query', sourceTables: ['public.orders'] })]);
    const [d] = payloadOf(renderRetrieval(mergePacks(pack([]), found), found).text).datasets;
    expect(d).toMatchObject({ name: 'recent', sourceKind: 'query', sourceTables: ['public.orders'] });
    expect(d).not.toHaveProperty('source');
  });
});

describe('createInvestigationBudget (#858)', () => {
  it('counts every call, probes on their own too, and nothing over a cap', () => {
    const b = createInvestigationBudget({ maxToolCallsPerSubQuestion: 3, maxProbesPerSubQuestion: 1 });
    expect([b.tryUse('probe_sql'), b.tryUse('probe_sql'), b.tryUse('retrieve'), b.tryUse('submit'), b.tryUse('retrieve')]).toEqual([true, false, true, true, false]);
    expect(b).toMatchObject({ toolCalls: 3, probes: 1, maxToolCalls: 3, maxProbes: 1 });
  });
});
