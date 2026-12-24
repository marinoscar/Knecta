import { shopModel, field, expr } from '../../elements/__tests__/fixtures';
import { knectaValue, setKnectaValues } from '../../agent/osi/knecta-extensions';
import {
  finalizeRelationshipDrafts,
  joinKey,
  joinOf,
  otherRelationships,
  relationshipPromptDatasets,
  type RelationshipDraftContext,
} from '../relationship-draft';
import { buildRelationshipDraftPrompt, formatRelationshipDataset } from '../prompts/relationship-draft.prompt';

const noEvidence = { dataset: new Map<string, unknown>(), field: new Map<string, unknown>() };
const proposal = (extra: Record<string, unknown> = {}) => ({
  from: 'notes',
  from_columns: ['note_id'],
  to: 'orders',
  to_columns: ['order_id'],
  cardinality: 'many_to_one',
  description: 'Each note is about one order.',
  reason: 'Ids match',
  ...extra,
});

const ctx = (extra: Partial<RelationshipDraftContext> = {}): RelationshipDraftContext => ({
  doc: shopModel(),
  scope: { anchor: 'notes' },
  max: 5,
  form: null,
  existing: [],
  exclude: [],
  takenNames: [],
  ...extra,
});
const finalize = (relationships: unknown[], extra: Partial<RelationshipDraftContext> = {}) =>
  finalizeRelationshipDrafts({ relationships }, ctx(extra))!;

describe('joins (SMA.4)', () => {
  const join = { from: 'orders', fromColumns: ['a', 'b'], to: 'customers', toColumns: ['x', 'y'] };

  it('reads a join only when both ends and paired columns are there', () => {
    expect(joinOf({ from: 'o', to: 'c', from_columns: ['a'], to_columns: ['b'] })).toEqual({ from: 'o', fromColumns: ['a'], to: 'c', toColumns: ['b'] });
    for (const bad of [null, 'x', {}, { from: 'o', to: 'c', from_columns: ['a'], to_columns: [] }, { from: 'o', from_columns: ['a'], to_columns: ['b'] }]) {
      expect(joinOf(bad)).toBeNull();
    }
  });

  it('keys a join ignoring direction, column order and letter case, not the pairing', () => {
    const key = joinKey(join);
    expect(joinKey({ from: 'Customers', fromColumns: ['Y', 'x'], to: 'ORDERS', toColumns: ['B', 'a'] })).toBe(key);
    expect(joinKey({ ...join, toColumns: ['y', 'x'] })).not.toBe(key);
  });

  it('lists the relationships of the document without the edited one', () => {
    expect(otherRelationships(shopModel(), null)).toHaveLength(1);
    expect(otherRelationships(shopModel(), 'orders_to_customers')).toEqual([]);
  });
});

describe('relationshipPromptDatasets (SMA.4)', () => {
  it('gives exactly the two datasets of a pair, with keys and stored counts', () => {
    const { datasets, omitted } = relationshipPromptDatasets(
      shopModel(),
      { pair: ['orders', 'customers'] },
      { dataset: new Map([['orders', { rowCountEstimate: 9 }]]), field: new Map([['orders.customer_id', { distinctCount: 4, emptyShare: 0.25 }]]) },
      () => true,
      0,
    );
    expect(omitted).toEqual([]);
    expect(datasets.map((d) => d.name)).toEqual(['customers', 'orders']);
    expect(datasets[1]).toMatchObject({ rowCountEstimate: 9, primaryKey: ['order_id'] });
    expect(datasets[1].fields[1]).toMatchObject({ name: 'customer_id', distinctCount: 4, emptyShare: 0.25, dataType: 'text' });
    expect(datasets[1].fields[0].isPrimaryKey).toBe(true);
  });

  it('keeps the anchor and the most related datasets when the budget is small, and lists the rest', () => {
    const doc = shopModel();
    const { datasets, omitted } = relationshipPromptDatasets(doc, { anchor: 'orders' }, noEvidence, () => true, 0);
    expect(datasets.map((d) => d.name)).toEqual(['orders']);
    expect(omitted).toEqual(['customers', 'notes']);
    const size = (name: string) =>
      formatRelationshipDataset(relationshipPromptDatasets(doc, { anchor: name }, noEvidence, () => true, 0).datasets[0]).length;
    const two = relationshipPromptDatasets(doc, { anchor: 'orders' }, noEvidence, () => true, Math.ceil((size('orders') + size('customers')) / 3.5) + 1);
    expect(two.datasets.map((d) => d.name)).toContain('customers');
    expect(two.omitted).toContain('notes');
  });

  it('leaves out computed fields and counts that no longer hold', () => {
    const doc = shopModel();
    doc.semantic_model[0].datasets[2].fields.push(field('upper_body', { expression: expr('UPPER(body)') }));
    const { datasets } = relationshipPromptDatasets(
      doc,
      { anchor: 'notes' },
      { dataset: new Map([['notes', { rowCountEstimate: 5 }]]), field: new Map([['notes.note_id', { distinctCount: 5 }]]) },
      (name) => name !== 'notes',
      100_000,
    );
    const notes = datasets.find((d) => d.name === 'notes')!;
    expect(notes.fields.map((f) => f.name)).toEqual(['note_id', 'body']);
    expect(notes.rowCountEstimate).toBeUndefined();
    expect(notes.fields[0].distinctCount).toBeUndefined();
  });
});

describe('finalizeRelationshipDrafts (SMA.4)', () => {
  it('builds a fragment with resolved names, a description and Knecta values', () => {
    const { drafts, dropped } = finalize([proposal({ from: 'Notes', from_columns: ['NOTE_ID'] })]);
    expect(dropped).toEqual([]);
    expect(drafts[0].reason).toBe('Ids match');
    expect(drafts[0].fragment).toMatchObject({
      name: 'notes_to_orders',
      from: 'notes',
      to: 'orders',
      from_columns: ['note_id'],
      to_columns: ['order_id'],
      ai_context: { instructions: 'Each note is about one order.' },
    });
    expect(knectaValue(drafts[0].fragment, 'source')).toBe('model_suggested');
    expect(knectaValue(drafts[0].fragment, 'cardinality')).toBe('many_to_one');
  });

  it.each([
    ['a missing dataset', proposal({ to: 'returns' }), 'returns', 'The model has no such dataset'],
    ['a missing column', proposal({ to_columns: ['ghost'] }), 'orders.ghost', 'The dataset has no such field'],
    ['a join outside the request', proposal({ from: 'orders', from_columns: ['customer_id'], to: 'customers', to_columns: ['customer_id'] }), 'orders to customers', 'It does not connect the datasets that were asked for'],
    ['a self join nobody asked for', proposal({ to: 'notes', to_columns: ['body'] }), 'notes to notes', 'It does not connect the datasets that were asked for'],
    ['unpaired columns', proposal({ to_columns: ['order_id', 'amount'] }), 'notes to orders', 'Its columns do not pair up'],
    ['an unreadable item', { from: 'notes' }, 'relationship', 'The answer for it could not be read'],
  ])('drops %s', (_label, item, what, reason) => {
    expect(finalize([item])).toEqual({ drafts: [], dropped: [{ what, reason }] });
  });

  it('drops existing, excluded (both directions), repeated and surplus candidates', () => {
    const join = joinOf(proposal())!;
    const reversed = { from: join.to, fromColumns: join.toColumns, to: join.from, toColumns: join.fromColumns };
    expect(finalize([proposal()], { existing: [reversed] }).dropped[0].reason).toBe('The model already has this relationship');
    expect(finalize([proposal()], { exclude: [join] }).dropped[0].reason).toBe('It is already in the editor');
    const repeated = finalize([proposal(), proposal()]);
    expect(repeated.drafts).toHaveLength(1);
    expect(repeated.dropped[0].reason).toBe('The answer held it twice');
    const surplus = finalize([proposal(), proposal({ from_columns: ['body'], to_columns: ['amount'] })], { max: 1 });
    expect(surplus.drafts).toHaveLength(1);
    expect(surplus.dropped[0].reason).toBe('There are more candidates than one request returns');
  });

  it('accepts either direction of a pair, and a self join only when asked for', () => {
    expect(finalize([proposal()], { scope: { pair: ['orders', 'notes'] } }).drafts).toHaveLength(1);
    const self = finalize([proposal({ from: 'orders', from_columns: ['customer_id'], to: 'orders', to_columns: ['order_id'] })], { scope: { pair: ['orders', 'orders'] } });
    expect(self.drafts[0].fragment.name).toBe('orders_to_orders');
  });

  it('gives a free name to each candidate and to a typed name', () => {
    const two = finalize([proposal(), proposal({ from_columns: ['body'], to_columns: ['amount'] })], { takenNames: ['notes_to_orders'] });
    expect(two.drafts.map((d) => d.fragment.name)).toEqual(['notes_note_id_to_orders', 'notes_body_to_orders']);
    const typed = finalize([proposal()], { form: { name: 'my_join' }, takenNames: ['my_join'] });
    expect(typed.drafts[0].fragment.name).toBe('my_join_2');
  });

  it('is null for an answer without a list, and empty for an empty list', () => {
    expect(finalizeRelationshipDrafts({ nope: true }, ctx())).toBeNull();
    expect(finalizeRelationshipDrafts(null, ctx())).toBeNull();
    expect(finalize([])).toEqual({ drafts: [], dropped: [] });
  });

  const proven = () => {
    const form: any = { name: 'r', from: 'notes', to: 'orders', from_columns: ['note_id'], to_columns: ['order_id'], extra: 'kept' };
    setKnectaValues(form, {
      source: 'database_constraint',
      cardinality: 'one_to_one',
      confidence: 'high',
      overlap_ratio: 0.9,
      check_status: 'passed',
      column_types: { from_columns: { note_id: { data_type: 'text' } } },
    });
    return form;
  };

  it('keeps what was proven about a stored relationship when the join is the same', () => {
    const { fragment } = finalize([proposal()], { form: proven() }).drafts[0];
    expect(fragment.extra).toBe('kept');
    expect(knectaValue(fragment, 'source')).toBe('database_constraint');
    expect(knectaValue(fragment, 'cardinality')).toBe('one_to_one');
    expect(knectaValue(fragment, 'overlap_ratio')).toBe(0.9);
    expect(knectaValue(fragment, 'check_status')).toBe('passed');
  });

  it.each([
    ['other columns', proposal({ from_columns: ['body'] })],
    ['the direction swapped', proposal({ from: 'orders', from_columns: ['order_id'], to: 'notes', to_columns: ['note_id'] })],
  ])('clears what was proven when the draft has %s', (_label, item) => {
    const form = proven();
    const before = JSON.stringify(form);
    const { fragment } = finalize([item], { form }).drafts[0];
    expect(knectaValue(fragment, 'source')).toBe('model_suggested');
    expect(knectaValue(fragment, 'cardinality')).toBe('many_to_one');
    for (const key of ['column_types', 'confidence', 'overlap_ratio', 'check_status']) expect(knectaValue(fragment, key)).toBeUndefined();
    expect(JSON.stringify(form)).toBe(before);
  });
});

describe('relationship draft prompt (SMA.4)', () => {
  const { datasets } = relationshipPromptDatasets(shopModel(), { pair: ['orders', 'customers'] }, noEvidence, () => true, 100_000);
  const params = {
    modelName: 'shop',
    datasets,
    scope: { pair: ['orders', 'customers'] as [string, string] },
    max: 1,
    known: [],
    form: { name: '', join: null, description: '' },
    mode: 'grounded' as const,
    context: null,
    request: '',
  };

  it('asks for one join of a pair, without optional sections', () => {
    const text = buildRelationshipDraftPrompt(params);
    expect(text).toContain('Propose the one relationship that joins "orders" and "customers".');
    expect(text).toContain('Primary key: order_id');
    expect(text).toContain('- customer_id: text');
    expect(text).toContain('None.');
    expect(text).not.toContain('## Business context');
    expect(text).not.toContain('## The relationship in the editor');
    expect(text).not.toContain('## What the person asks');
  });

  it('asks for candidates of one dataset with the known joins, form, context and request', () => {
    const join = { from: 'orders', fromColumns: ['customer_id'], to: 'customers', toColumns: ['customer_id'] };
    const text = buildRelationshipDraftPrompt({
      ...params,
      scope: { anchor: 'orders' },
      max: 5,
      known: [join],
      form: { name: 'r', join, description: 'old words' },
      mode: 'creative',
      context: 'CTX-TEXT',
      request: 'ASK-TEXT',
    });
    expect(text).toContain('Propose up to 5 relationships that join "orders"');
    expect(text).toContain('- orders.(customer_id) -> customers.(customer_id)');
    for (const part of ['- name: r', '- description: old words', 'CTX-TEXT', 'ASK-TEXT', 'say in "reason" that it is a guess']) expect(text).toContain(part);
  });

  it('never holds a stored sample value', () => {
    const doc = shopModel();
    doc.semantic_model[0].datasets[1].fields[1].ai_context.sample_data = ['SECRET-SAMPLE'];
    const built = relationshipPromptDatasets(doc, { anchor: 'orders' }, noEvidence, () => true, 100_000).datasets;
    expect(buildRelationshipDraftPrompt({ ...params, datasets: built })).not.toContain('SECRET-SAMPLE');
  });
});

describe('a draft in a model with two connections (#645)', () => {
  const sources = [
    { key: 'ventas', connectionId: 'c1', databaseName: 'db' },
    { key: 'ops', connectionId: 'c2', databaseName: 'db' },
  ];
  /** The shop model with `notes` in the second connection. */
  const doc = () => {
    const model = shopModel() as any;
    for (const d of model.semantic_model[0].datasets) setKnectaValues(d, { source_key: d.name === 'notes' ? 'ops' : 'ventas' });
    return model;
  };
  const orders = proposal({ from: 'orders', from_columns: ['customer_id'], to: 'customers', to_columns: ['customer_id'] });

  it('marks a join between connections and takes the mark off one inside a connection', () => {
    const form = { name: 'kept', from: 'notes', to: 'orders', from_columns: ['note_id'], to_columns: ['order_id'] } as any;
    const across = finalize([proposal()], { doc: doc(), sources });
    expect(knectaValue(across.drafts[0].fragment, 'cross_source')).toBe(true);
    setKnectaValues(form, { cross_source: true });
    const inside = finalize([orders], { doc: doc(), sources, scope: { anchor: 'orders' }, form });
    expect(knectaValue(inside.drafts[0].fragment, 'cross_source')).toBeUndefined();
  });

  it('names the connection of each dataset in the prompt, and only with several', () => {
    const connections = sources.map((s) => ({ ...s, dbType: 'postgresql' }));
    const named = (list: typeof connections) =>
      relationshipPromptDatasets(doc(), { pair: ['orders', 'notes'] }, noEvidence, () => true, 0, list).datasets.map(formatRelationshipDataset);
    expect(named(connections).join('\n')).toContain('Connection: ops (PostgreSQL)');
    expect(named([connections[0]]).join('\n')).not.toContain('Connection:');
  });
});
