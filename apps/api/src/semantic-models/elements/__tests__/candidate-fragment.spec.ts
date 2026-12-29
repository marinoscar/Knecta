import { knectaValue, setKnectaValues } from '../../agent/osi/knecta-extensions';
import { setQuerySources } from '../../sources/dataset-source';
import {
  MAX_ELEMENT_KEY,
  candidateConflicts,
  candidateKey,
  checkCandidate,
  mapProblems,
  normalizeFragment,
  spliceCandidate,
} from '../candidate-fragment';
import { authoringDocument, returnsDataset, returnsToOrders, typed } from './authoring-fixtures';
import { expr } from './fixtures';

const metric = (name = 'aov', expression = 'SUM(orders.amount) / COUNT(*)') => ({ name, expression: expr(expression) });

describe('spliceCandidate (#620)', () => {
  it('appends a new element of each kind and points at it, without changing its input', () => {
    const document = authoringDocument();
    const before = JSON.stringify(document);
    const at = (c: any) => spliceCandidate(document, c).pointers;
    expect(at({ kind: 'metric', fragment: metric() })).toEqual([{ document: '/semantic_model/0/metrics/4', fragment: '' }]);
    expect(at({ kind: 'field', dataset: 'orders', fragment: typed('total') })).toEqual([
      { document: '/semantic_model/0/datasets/1/fields/4', fragment: '' },
    ]);
    expect(at({ kind: 'dataset', fragment: returnsDataset(), relationships: [returnsToOrders('a'), returnsToOrders('b')] })).toEqual([
      { document: '/semantic_model/0/datasets/3', fragment: '' },
      { document: '/semantic_model/0/relationships/1', fragment: '/relationships/0' },
      { document: '/semantic_model/0/relationships/2', fragment: '/relationships/1' },
    ]);
    expect(JSON.stringify(document)).toBe(before);
  });

  it('replaces a stored element in its place, and adds a datasetFragment last', () => {
    const spliced = spliceCandidate(authoringDocument(), {
      kind: 'relationship',
      fragment: returnsToOrders('orders_to_customers'),
      replaceKey: 'orders_to_customers',
      datasetFragment: returnsDataset(),
    });
    const def = (spliced.document as any).semantic_model[0];
    expect(spliced.pointers).toEqual([{ document: '/semantic_model/0/relationships/0', fragment: '' }]);
    expect(def.relationships).toHaveLength(1);
    expect(def.datasets.map((d: any) => d.name)).toEqual(['customers', 'orders', 'notes', 'returns']);
  });

  it('refuses a field of a dataset that is not there, and a replaced key that is not there', () => {
    expect(() => spliceCandidate(authoringDocument(), { kind: 'field', dataset: 'nope', fragment: {} })).toThrow(/not in the document/);
    expect(() => spliceCandidate(authoringDocument(), { kind: 'metric', fragment: {}, replaceKey: 'nope' })).toThrow(/not in the document/);
  });
});

describe('mapProblems (#620)', () => {
  it('turns document pointers of the candidate into fragment pointers and keeps the rest', () => {
    const pointers = [
      { document: '/semantic_model/0/datasets/1', fragment: '' },
      { document: '/semantic_model/0/relationships/2', fragment: '/relationships/0' },
    ];
    const result = mapProblems(
      [
        { pointer: '/semantic_model/0/datasets/1/fields/0/name', message: 'a' },
        { pointer: '/semantic_model/0/datasets/1', message: 'b' },
        { pointer: '/semantic_model/0/datasets/10/name', message: 'other dataset' },
        { pointer: '/semantic_model/0/relationships/2/from', message: 'c' },
      ],
      pointers,
    );
    expect(result.problems.map((p) => p.pointer)).toEqual(['/fields/0/name', '', '/relationships/0/from']);
    expect(result.documentProblems.map((p) => p.pointer)).toEqual(['/semantic_model/0/datasets/10/name']);
  });
});

describe('candidate keys and conflicts (#620)', () => {
  const document = authoringDocument();

  it('names the key a candidate would have', () => {
    expect(candidateKey({ kind: 'field', dataset: 'orders', fragment: { name: 'x' } }, document)).toBe('orders.x');
    expect(candidateKey({ kind: 'field', fragment: { name: 'total' }, replaceKey: 'orders.amount' }, document)).toBe('orders.total');
    expect(candidateKey({ kind: 'metric', fragment: { name: 'm' } }, document)).toBe('m');
    expect(candidateKey({ kind: 'dataset', fragment: {} }, document)).toBeNull();
  });

  it('a name is taken, and a table is used, also written another way', () => {
    expect(candidateConflicts(document, { kind: 'metric', fragment: { name: 'order_count' } })).toEqual({ key: 'order_count', sourceDataset: null });
    for (const source of ['db.public.orders', 'public.ORDERS', 'other."public"."orders"']) {
      expect(candidateConflicts(document, { kind: 'dataset', fragment: { name: 'o2', source } })).toEqual({ key: null, sourceDataset: 'orders' });
    }
    // Replacing a dataset with its own name and table is no conflict
    expect(candidateConflicts(document, { kind: 'dataset', fragment: { name: 'orders', source: 'db.public.orders' }, replaceKey: 'orders' })).toEqual({
      key: null,
      sourceDataset: null,
    });
    expect(candidateConflicts(document, { kind: 'dataset', fragment: { name: 'orders', source: 'db.public.notes' }, replaceKey: 'orders' })).toEqual({
      key: null,
      sourceDataset: 'notes',
    });
  });
});

describe('normalizeFragment (#620)', () => {
  it('moves the Knecta values into the extension and leaves other unknown keys', () => {
    const f = normalizeFragment('field', { name: 'x', data_type: 'numeric', bogus: 1 });
    expect(f).not.toHaveProperty('data_type');
    expect(f.bogus).toBe(1);
    expect(knectaValue(f, 'data_type')).toBe('numeric');

    const m = normalizeFragment('metric', { name: 'm', label: 'Revenue' });
    expect(m).not.toHaveProperty('label');
    expect(knectaValue(m, 'label')).toBe('Revenue');

    const d = normalizeFragment('dataset', { name: 'd', fields: [{ name: 'a', data_type: 'text' }] });
    expect(knectaValue(d.fields[0], 'data_type')).toBe('text');

    // A value of the wrong type stays for the schema to report
    expect(normalizeFragment('field', { name: 'x', data_type: 5 }).data_type).toBe(5);
  });

  it("stores a relationship's description as ai_context.instructions", () => {
    expect(normalizeFragment('relationship', { name: 'r', ai_context: 'note' }).ai_context).toEqual({ instructions: 'note' });
    expect(normalizeFragment('relationship', { name: 'r', ai_context: { notes: 'old', other: 1 } }).ai_context).toEqual({ other: 1, instructions: 'old' });
    const r = normalizeFragment('relationship', { name: 'r', cardinality: 'many_to_one' });
    expect(knectaValue(r, 'cardinality')).toBe('many_to_one');
  });

  it('never takes a check result from the fragment; keeps the stored one only for the same join', () => {
    const stored: any = returnsToOrders('r');
    setKnectaValues(stored, { check_status: 'passed' });
    const claimed: any = returnsToOrders('r', { ai_context: { check_status: 'passed' } });
    setKnectaValues(claimed, { check_status: 'passed' });
    expect(knectaValue(normalizeFragment('relationship', claimed), 'check_status')).toBeUndefined();
    expect(knectaValue(normalizeFragment('relationship', returnsToOrders('r2'), stored), 'check_status')).toBe('passed');
    const moved = normalizeFragment('relationship', { ...claimed, to_columns: ['customer_id'] }, stored);
    expect(knectaValue(moved, 'check_status')).toBeUndefined();
    expect(moved.ai_context ?? {}).not.toHaveProperty('check_status');
  });
});

describe('checkCandidate (#620)', () => {
  const check = (c: any) => checkCandidate(authoringDocument(), c);

  it('accepts a valid element of each kind', () => {
    for (const c of [
      { kind: 'dataset', fragment: returnsDataset(), relationships: [returnsToOrders()] },
      { kind: 'field', dataset: 'orders', fragment: typed('total', 'numeric') },
      { kind: 'relationship', fragment: returnsToOrders(), datasetFragment: returnsDataset() },
      { kind: 'metric', fragment: metric() },
    ]) {
      const result = check(c);
      expect(result).toMatchObject({ valid: true, code: null, problems: [], documentProblems: [], fatalIssues: [] });
      expect(result.checked).not.toBeNull();
    }
  });

  it.each(['dataset', 'metric', 'relationship', 'field'])('%s: structural problems point inside the fragment', (kind) => {
    const result = check({ kind, fragment: {}, ...(kind === 'field' ? { dataset: 'orders' } : {}) });
    expect(result).toMatchObject({ valid: false, code: 'MODEL_INVALID', checked: null });
    expect(result.problems.map((p) => p.pointer)).toContain('/name');
    expect(result.problems.every((p) => p.code === 'structural' && !p.pointer.startsWith('/semantic_model'))).toBe(true);
    expect(result.documentProblems).toEqual([]);
  });

  it('an unknown key fails the Ossie schema, with its pointer', () => {
    const result = check({ kind: 'dataset', fragment: returnsDataset({ bogus: 1 }) });
    expect(result).toMatchObject({ valid: false, code: 'OSSIE_SCHEMA_INVALID' });
    expect(result.problems.length).toBeGreaterThan(0);
    expect(result.problems.every((p) => p.code === 'schema' && !p.pointer.startsWith('/semantic_model'))).toBe(true);
  });

  it('a relationship of a new dataset is marked /relationships/<i>', () => {
    const result = check({
      kind: 'dataset',
      fragment: returnsDataset(),
      relationships: [returnsToOrders('ok'), returnsToOrders('bad', { from_columns: ['zz'] }), returnsToOrders('far', { from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['customer_id'] })],
    });
    expect(result.valid).toBe(false);
    const pointers = result.problems.map((p) => p.pointer);
    expect(pointers).toEqual(expect.arrayContaining(['/relationships/1/from_columns/0', '/relationships/2/from']));
    expect(pointers.some((p) => p.startsWith('/relationships/0'))).toBe(false);
  });

  it('a taken name is one problem on /name; a metric name cannot contain "::"; keys are limited', () => {
    expect(check({ kind: 'metric', fragment: metric('order_count') }).problems.filter((p) => p.pointer === '/name')).toHaveLength(1);
    expect(check({ kind: 'metric', fragment: metric('a::b') }).problems.map((p) => p.pointer)).toContain('/name');
    expect(check({ kind: 'metric', fragment: metric('x'.repeat(MAX_ELEMENT_KEY + 1)) }).problems.map((p) => p.pointer)).toContain('/name');
    expect(
      check({ kind: 'dataset', fragment: returnsDataset({ fields: [typed('x'.repeat(MAX_ELEMENT_KEY))], primary_key: undefined }) }).problems.map((p) => p.pointer),
    ).toContain('/fields/0/name');
  });

  it('a stored dataset cannot lose a field', () => {
    const document = authoringDocument();
    const orders = document.semantic_model[0].datasets[1];
    const result = checkCandidate(document, { kind: 'dataset', replaceKey: 'orders', fragment: { ...orders, fields: orders.fields.slice(0, 2) } });
    expect(result.valid).toBe(false);
    expect(result.problems).toEqual(expect.arrayContaining([expect.objectContaining({ pointer: '/fields', message: 'stored fields are missing: amount, order_date' })]));
  });

  it('does not throw on junk', () => {
    const junk = [
      { name: 5 },
      { name: 'a', fields: 'x', source: 3, primary_key: [{}], unique_keys: 7 },
      { name: 'a', from: {}, to: [], from_columns: [1], to_columns: 'x', ai_context: [], custom_extensions: 'x' },
      { name: 'a', expression: { dialects: [null, 3] }, custom_extensions: [1] },
      { name: 'a', fields: [null, 1] },
    ];
    for (const fragment of junk) {
      for (const kind of ['dataset', 'metric', 'relationship', 'field'] as const) {
        const c = { kind, fragment: normalizeFragment(kind, fragment), ...(kind === 'field' ? { dataset: 'orders' } : {}) };
        expect(check(c).valid).toBe(false);
      }
    }
  });
});

describe('the same query over other sources (#1325)', () => {
  const SQL = 'SELECT c.id FROM public.customers c';
  const query = (name: string, keys: string[] | null, source = SQL): any => {
    const d: any = { name, source, primary_key: ['id'], fields: [] };
    if (keys) setQuerySources(d, keys);
    return d;
  };
  const SOURCES = ['shop', 'crm', 'erp'].map((key) => ({ key, connectionId: `c-${key}`, databaseName: key, dbType: 'postgresql' })) as any;
  const conflict = (stored: any, candidate: any, sources: any, replaceKey?: string) =>
    candidateConflicts({ version: '0.1.1', semantic_model: [{ name: 'm', datasets: [stored, query('mine', ['erp'], 'SELECT 2 AS id')] }] }, { kind: 'dataset', fragment: candidate, sources, ...(replaceKey ? { replaceKey } : {}) }).sourceDataset;

  it.each([
    ['the same source', ['shop'], ['shop'], 3, 'own'],
    ['the same sources in another order', ['shop', 'crm'], ['crm', 'shop'], 3, 'own'],
    ['another source', ['shop'], ['crm'], 3, null],
    ['one of its two sources', ['shop', 'crm'], ['shop'], 3, null],
    ['the only source, named by one of the two', null, ['shop'], 1, 'own'],
    ['a stored one whose source cannot be told', null, ['crm'], 3, 'own'],
    ['a new one whose source cannot be told', ['shop'], null, 3, 'own'],
    ['a source the model does not have', ['gone'], ['crm'], 3, 'own'],
  ] as const)('%s', (_name, stored, added, count, expected) => {
    const sources = SOURCES.slice(0, count);
    expect(conflict(query('own', stored as any), query('new', added as any, `-- c\n${SQL};`), sources)).toBe(expected);
    // A replace is judged the same
    expect(conflict(query('own', stored as any), query('mine', added as any), sources, 'mine')).toBe(expected);
  });
});
