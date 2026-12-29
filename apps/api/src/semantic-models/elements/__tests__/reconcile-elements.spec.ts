import { extractElements, referencesTo, removeElement, insertElement, summarizeFragment } from '../element-document';
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { planReconcile, ReconcileRow } from '../reconcile-elements';
import { field, expr, shopModel } from './fixtures';
import { setQuerySources } from '../../sources/dataset-source';

/** Rows exactly matching a document, with ids `id:<kind>:<key>`. */
function rowsFor(doc: unknown, overrides: Partial<ReconcileRow>[] = []): ReconcileRow[] {
  const rows = extractElements(doc).map((e) => ({ id: `id:${e.kind}:${e.key}`, kind: e.kind, key: e.key, inModel: true }));
  return [...rows, ...(overrides as ReconcileRow[])];
}

describe('element keys (SMQ.5)', () => {
  it('extracts datasets, fields, relationships and metrics with the section 5.4 keys', () => {
    const doc = shopModel();
    doc.semantic_model[0].datasets[1].metrics = [{ name: 'avg_amount', expression: expr('AVG(amount)') }];
    const keys = extractElements(doc).map((e) => `${e.kind}:${e.key}`);
    expect(keys).toEqual(
      expect.arrayContaining([
        'dataset:orders',
        'field:orders.order_date',
        'relationship:orders_to_customers',
        'metric:total_revenue',
        'metric:orders::avg_amount',
      ]),
    );
    expect(keys).toHaveLength(3 + 9 + 1 + 3 + 1);
  });

  it('returns nothing for a document without a definition', () => {
    expect(extractElements(null)).toEqual([]);
    expect(extractElements({ semantic_model: [] })).toEqual([]);
  });
});

describe('planReconcile (SMQ.5)', () => {
  it('does not read the SMQ.4 normalization (Knecta values moved to custom_extensions) as an edit', () => {
    const legacy = shopModel();
    const normalized = checkOssieDocument(legacy).document;
    expect(JSON.stringify(normalized)).not.toBe(JSON.stringify(legacy));
    const plan = planReconcile({ previous: legacy, next: normalized, rows: rowsFor(legacy), markEdits: true });
    expect(plan).toMatchObject({ create: [], remove: [], rename: [], edited: [] });
  });

  it('reads Knecta values from either place in a row summary', () => {
    const legacy = shopModel();
    const normalized: any = checkOssieDocument(legacy).document;
    const ds = (d: any) => d.semantic_model[0].datasets[1];
    expect(summarizeFragment('dataset', ds(normalized)).label).toBe('Orders');
    expect(summarizeFragment('dataset', ds(legacy)).label).toBe('Orders');
    expect(summarizeFragment('field', ds(normalized).fields[0]).dataType).toBe('text');
    expect(summarizeFragment('field', ds(legacy).fields[0]).dataType).toBe('text');
  });

  it('does nothing when rows and document agree', () => {
    const doc = shopModel();
    expect(planReconcile({ previous: doc, next: doc, rows: rowsFor(doc), markEdits: true })).toEqual({
      create: [],
      remove: [],
      rename: [],
      reinstate: [],
      edited: [],
      joinEdited: [],
      formulaEdited: [],
    });
  });

  it('creates rows for every element of a model that has none', () => {
    const doc = shopModel();
    const plan = planReconcile({ previous: null, next: doc, rows: [] });
    expect(plan.create).toHaveLength(extractElements(doc).length);
    expect(plan.remove).toEqual([]);
  });

  it('adds a row for a new element and drops the row of a removed one', () => {
    const prev = shopModel();
    const next = shopModel();
    next.semantic_model[0].metrics.push({ name: 'avg_order', expression: expr('AVG(orders.amount)') });
    next.semantic_model[0].datasets[0].fields.splice(2, 1); // customers.region
    const plan = planReconcile({ previous: prev, next, rows: rowsFor(prev) });
    expect(plan.create).toEqual([{ kind: 'metric', key: 'avg_order' }]);
    expect(plan.remove).toEqual(['id:field:customers.region']);
    expect(plan.rename).toEqual([]);
  });

  it('keeps an out-of-model row (a rejected proposal) that is not in the document', () => {
    const doc = shopModel();
    const rows = rowsFor(doc, [{ id: 'rejected-1', kind: 'metric', key: 'old_metric', inModel: false }]);
    const plan = planReconcile({ previous: doc, next: doc, rows });
    expect(plan.remove).toEqual([]);
  });

  it('reinstates an out-of-model row whose element is back in the document', () => {
    const doc = shopModel();
    const rows = rowsFor(doc).map((r) => (r.key === 'total_revenue' ? { ...r, inModel: false } : r));
    const plan = planReconcile({ previous: null, next: doc, rows });
    expect(plan.reinstate).toEqual(['id:metric:total_revenue']);
    expect(plan.create).toEqual([]);
  });

  it('renames a metric row instead of dropping it, and marks it edited', () => {
    const prev = shopModel();
    const next = shopModel();
    next.semantic_model[0].metrics[0].name = 'revenue';
    const plan = planReconcile({ previous: prev, next, rows: rowsFor(prev), markEdits: true });
    expect(plan.rename).toEqual([{ id: 'id:metric:total_revenue', from: 'total_revenue', to: 'revenue' }]);
    expect(plan.create).toEqual([]);
    expect(plan.remove).toEqual([]);
    expect(plan.edited).toEqual(['id:metric:total_revenue']);
  });

  it('renames a relationship and a field', () => {
    const prev = shopModel();
    const next = shopModel();
    next.semantic_model[0].relationships[0].name = 'order_customer';
    next.semantic_model[0].datasets[1].fields[3].name = 'ordered_on';
    const plan = planReconcile({ previous: prev, next, rows: rowsFor(prev) });
    expect(plan.rename).toEqual(
      expect.arrayContaining([
        { id: 'id:relationship:orders_to_customers', from: 'orders_to_customers', to: 'order_customer' },
        { id: 'id:field:orders.order_date', from: 'orders.order_date', to: 'orders.ordered_on' },
      ]),
    );
    expect(plan.create).toEqual([]);
    expect(plan.remove).toEqual([]);
  });

  it('renames a dataset together with its fields', () => {
    const prev = shopModel();
    const next = shopModel();
    next.semantic_model[0].datasets[2].name = 'remarks';
    const plan = planReconcile({ previous: prev, next, rows: rowsFor(prev) });
    expect(plan.rename).toEqual(
      expect.arrayContaining([
        { id: 'id:dataset:notes', from: 'notes', to: 'remarks' },
        { id: 'id:field:notes.note_id', from: 'notes.note_id', to: 'remarks.note_id' },
        { id: 'id:field:notes.body', from: 'notes.body', to: 'remarks.body' },
      ]),
    );
    expect(plan.rename).toHaveLength(3);
    expect(plan.create).toEqual([]);
    expect(plan.remove).toEqual([]);
  });

  it('treats an ambiguous rename (two same-identity candidates) as delete plus add', () => {
    const prev = shopModel();
    prev.semantic_model[0].metrics = [
      { name: 'a', expression: expr('COUNT(*)') },
      { name: 'b', expression: expr('COUNT(*)') },
    ];
    const next = shopModel();
    next.semantic_model[0].metrics = [
      { name: 'c', expression: expr('COUNT(*)') },
      { name: 'd', expression: expr('COUNT(*)') },
    ];
    const plan = planReconcile({ previous: prev, next, rows: rowsFor(prev) });
    expect(plan.rename).toEqual([]);
    expect(plan.remove.sort()).toEqual(['id:metric:a', 'id:metric:b']);
    expect(plan.create.map((c) => c.key).sort()).toEqual(['c', 'd']);
  });

  it('without a previous document a rename is a delete plus an add', () => {
    const prev = shopModel();
    const next = shopModel();
    next.semantic_model[0].metrics[0].name = 'revenue';
    const plan = planReconcile({ previous: null, next, rows: rowsFor(prev) });
    expect(plan.rename).toEqual([]);
    expect(plan.remove).toEqual(['id:metric:total_revenue']);
    expect(plan.create).toEqual([{ kind: 'metric', key: 'revenue' }]);
  });

  it('marks a changed element edited only with markEdits, and a dataset not for a field change', () => {
    const prev = shopModel();
    const next = shopModel();
    next.semantic_model[0].datasets[1].fields[2].description = 'Order amount';
    expect(planReconcile({ previous: prev, next, rows: rowsFor(prev) }).edited).toEqual([]);
    expect(planReconcile({ previous: prev, next, rows: rowsFor(prev), markEdits: true }).edited).toEqual(['id:field:orders.amount']);
  });

  it('does not rename onto a key that already has a row', () => {
    const prev = shopModel();
    const next = shopModel();
    next.semantic_model[0].metrics[0].name = 'revenue';
    const rows = rowsFor(prev, [{ id: 'proposal', kind: 'metric', key: 'revenue', inModel: false }]);
    const plan = planReconcile({ previous: prev, next, rows });
    expect(plan.rename).toEqual([]);
    expect(plan.remove).toEqual(['id:metric:total_revenue']);
    expect(plan.reinstate).toEqual(['proposal']);
  });
});

describe('document edits (SMQ.5)', () => {
  it('removes and restores a metric byte for byte', () => {
    const doc = shopModel();
    const before = JSON.stringify(doc);
    const { document, proposal } = removeElement(doc, 'metric', 'order_count');
    expect(document.semantic_model[0].metrics.map((m: any) => m.name)).toEqual(['total_revenue', 'customer_count']);
    expect(JSON.stringify(doc)).toBe(before); // input untouched
    expect(JSON.stringify(insertElement(document, proposal))).toBe(before);
  });

  it('restores a field into its dataset at its old position', () => {
    const doc = shopModel();
    const { document, proposal } = removeElement(doc, 'field', 'customers.region');
    expect(proposal).toMatchObject({ kind: 'field', dataset: 'customers', index: 2 });
    expect(JSON.stringify(insertElement(document, proposal))).toBe(JSON.stringify(doc));
  });

  it('refuses to restore a field whose dataset is gone, and a relationship whose ends are gone', () => {
    const doc = shopModel();
    const f = removeElement(doc, 'field', 'notes.body');
    const noNotes = removeElement(f.document, 'dataset', 'notes').document;
    expect(() => insertElement(noNotes, f.proposal)).toThrow(expect.objectContaining({ reason: 'parent_missing', keys: ['notes'] }));

    const r = removeElement(doc, 'relationship', 'orders_to_customers');
    const noCol = removeElement(r.document, 'field', 'orders.customer_id').document;
    expect(() => insertElement(noCol, r.proposal)).toThrow(
      expect.objectContaining({ reason: 'parent_missing', keys: ['orders.customer_id'] }),
    );
  });

  it('refuses to restore an element that is already in the document', () => {
    const doc = shopModel();
    const { proposal } = removeElement(doc, 'metric', 'order_count');
    expect(() => insertElement(doc, proposal)).toThrow(expect.objectContaining({ reason: 'exists' }));
  });

  it('finds what references a field: primary key, relationships and metrics', () => {
    const doc = shopModel();
    expect(referencesTo(doc, 'field', 'orders.customer_id')).toEqual(['orders_to_customers']);
    expect(referencesTo(doc, 'field', 'orders.order_id')).toEqual(['orders', 'order_count']);
    expect(referencesTo(doc, 'field', 'orders.amount')).toEqual(['total_revenue']);
    expect(referencesTo(doc, 'field', 'customers.region')).toEqual([]);
  });

  it('reads quoted identifiers in metric expressions', () => {
    const doc = shopModel();
    doc.semantic_model[0].metrics[0].expression = expr('SUM("orders"."amount")');
    expect(referencesTo(doc, 'field', 'orders.amount')).toEqual(['total_revenue']);
  });

  it('finds what references a dataset: relationships and model metrics', () => {
    const doc = shopModel();
    expect(referencesTo(doc, 'dataset', 'customers')).toEqual(['orders_to_customers', 'customer_count']);
    expect(referencesTo(doc, 'dataset', 'notes')).toEqual([]);
  });

  it('a dataset metric references its own bare field names', () => {
    const doc = shopModel();
    doc.semantic_model[0].datasets[2].metrics = [{ name: 'note_count', expression: expr('COUNT(note_id)') }];
    doc.semantic_model[0].datasets[2].fields.push(field('note_idx'));
    expect(referencesTo(doc, 'field', 'notes.note_id')).toEqual(['notes::note_count']);
    expect(referencesTo(doc, 'field', 'notes.note_idx')).toEqual([]);
  });
});

describe('planReconcile with rename hints (#620)', () => {
  const rowsOf = (doc: any): ReconcileRow[] => extractElements(doc).map((e, i) => ({ id: `id${i}`, kind: e.kind, key: e.key, inModel: true }));
  const idOf = (rows: ReconcileRow[], key: string) => rows.find((r) => r.key === key)!.id;
  const clone = (v: any) => JSON.parse(JSON.stringify(v));

  it('keeps the row when the join changes with the name, and marks the join edited', () => {
    const previous = shopModel();
    const next = clone(previous);
    Object.assign(next.semantic_model[0].relationships[0], { name: 'o2c', to_columns: ['region'] });
    const rows = rowsOf(previous);
    const id = idOf(rows, 'orders_to_customers');
    const plan = planReconcile({ previous, next, rows, markEdits: true, renames: [{ elementId: id, newKey: 'o2c' }] });
    expect(plan.rename).toEqual([{ id, from: 'orders_to_customers', to: 'o2c' }]);
    expect(plan.edited).toEqual([id]);
    expect(plan.joinEdited).toEqual([id]);
    expect(plan.create).toEqual([]);
    expect(plan.remove).toEqual([]);
  });

  it('a renamed metric with a new formula is formulaEdited; with the same formula it is not', () => {
    const previous = shopModel();
    const next = clone(previous);
    next.semantic_model[0].metrics[0] = { name: 'rev', expression: expr('MAX(orders.amount)') };
    next.semantic_model[0].metrics[1].name = 'cnt';
    const rows = rowsOf(previous);
    const renames = [
      { elementId: idOf(rows, 'total_revenue'), newKey: 'rev' },
      { elementId: idOf(rows, 'order_count'), newKey: 'cnt' },
    ];
    const plan = planReconcile({ previous, next, rows, markEdits: true, renames });
    expect(plan.formulaEdited).toEqual([renames[0].elementId]);
    expect(plan.joinEdited).toEqual([]);
    expect(plan.rename).toHaveLength(2);
  });

  it('drops an out-of-model row that holds the new key', () => {
    const previous = shopModel();
    const next = clone(previous);
    next.semantic_model[0].metrics[0].name = 'gone';
    const rows = [...rowsOf(previous), { id: 'old', kind: 'metric' as const, key: 'gone', inModel: false }];
    const id = idOf(rows, 'total_revenue');
    const plan = planReconcile({ previous, next, rows, renames: [{ elementId: id, newKey: 'gone' }] });
    expect(plan.remove).toEqual(['old']);
    expect(plan.reinstate).toEqual([]);
    expect(plan.rename).toEqual([{ id, from: 'total_revenue', to: 'gone' }]);
  });
});

describe('datasets with the same query over other sources (#1325)', () => {
  const dataset = (name: string, keys: string[] | null) => {
    const d: any = { name, source: 'SELECT c.id FROM public.customers c', primary_key: ['id'], fields: [field('id')] };
    if (keys) setQuerySources(d, keys);
    return d;
  };
  const doc = (...datasets: any[]): any => ({
    version: '0.1.1',
    semantic_model: [{ name: 'm', datasets: [{ name: 'orders', source: 'db.public.orders', fields: [field('customer_id')] }, ...datasets], relationships: datasets.map((d) => ({ name: `to_${d.name}`, from: 'orders', to: d.name, from_columns: ['customer_id'], to_columns: ['id'] })) }],
  });
  const renamesOf = (previous: any, next: any) =>
    planReconcile({ previous, next, rows: rowsFor(previous) })
      .rename.map((r) => `${r.from}>${r.to}`)
      .sort();

  it('one that takes the place of the other gets rows of its own, and so do its field and relationship', () => {
    const plan = planReconcile({ previous: doc(dataset('own', ['shop'])), next: doc(dataset('other', ['crm'])), rows: rowsFor(doc(dataset('own', ['shop']))) });
    expect(plan.rename).toEqual([]);
    expect([...plan.remove].sort()).toEqual(['id:dataset:own', 'id:field:own.id', 'id:relationship:to_own']);
    expect(plan.create.map((c) => c.key).sort()).toEqual(['other', 'other.id', 'to_other']);
  });

  it('a rename keeps its row: beside the other one, both at once, and when the source was not named before', () => {
    const renamed = ['own.id>mine.id', 'own>mine', 'to_own>to_mine'];
    expect(renamesOf(doc(dataset('own', ['shop'])), doc(dataset('mine', ['shop']), dataset('other', ['crm'])))).toEqual(renamed);
    expect(renamesOf(doc(dataset('own', null)), doc(dataset('mine', ['shop'])))).toEqual(renamed);
    expect(renamesOf(doc(dataset('own', ['shop']), dataset('other', ['crm'])), doc(dataset('theirs', ['crm']), dataset('mine', ['shop'])))).toEqual(
      ['other.id>theirs.id', 'other>theirs', 'to_other>to_theirs', ...renamed].sort(),
    );
  });
});
