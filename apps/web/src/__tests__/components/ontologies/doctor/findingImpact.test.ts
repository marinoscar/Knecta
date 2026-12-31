/** What changed in the source and what a finding affects (OD.9), for every code. */
import { describe, it, expect } from 'vitest';
import { DOCTOR_FINDING_CODES, type DoctorAffects, type DoctorFindingCode, type DoctorRef, type DoctorSubjectKind } from '../../../../services/ontologyDoctor';
import { impactOf, sourceChanges } from '../../../../components/ontologies/doctor/findingImpact';
import { detail, finding, noAffects, LAYER_OF } from './fixtures';

const ref = (kind: DoctorSubjectKind, key: string, name = key.split('.').pop() as string): DoctorRef => ({ kind, key, name });
const affects = (over: Partial<DoctorAffects>): DoctorAffects => ({ ...noAffects(), ...over });
const ctx = { ontologyId: 'onto-1', semanticModelId: 'sm-1', hasPermission: () => true };

const everything = affects({
  fields: [ref('field', 'orders.amount')],
  relationships: [ref('relationship', 'o_to_c')],
  metrics: [ref('metric', 'orders::net', 'net')],
  concepts: [ref('concept', 'Order')],
  verifiedQueries: [ref('verified_query', 'q-1', 'q-1')],
  valueIndexFields: [ref('field', 'orders.status')],
});

describe('sourceChanges', () => {
  it('has a layer in the fixtures for every code', () => {
    expect(Object.keys(LAYER_OF).sort()).toEqual([...DOCTOR_FINDING_CODES].sort());
  });

  // null: no "What changed in the source".
  const HEADING: Record<DoctorFindingCode, string | null> = Object.fromEntries(DOCTOR_FINDING_CODES.map((c) => [c, null])) as Record<DoctorFindingCode, string | null>;
  Object.assign(HEADING, {
    table_removed: 'What changed in the source',
    column_removed: 'What changed in the source',
    column_type_changed: 'What changed in the source',
    new_table: 'What changed in the source',
    new_column: 'What changed in the source',
    table_unreadable: 'What could not be read in the source',
  });

  it.each(DOCTOR_FINDING_CODES)('%s: has a section only when the source says something, and prints no placeholder', (code) => {
    const f = finding({
      code,
      layer: LAYER_OF[code],
      subject: { kind: 'column', key: 'orders.amt', dataset: 'orders', field: 'amt', source: 'public.orders' },
      evidence: { tables: ['public.a'], columns: ['x'] },
    });
    const result = sourceChanges(f);
    expect(result?.heading ?? null).toBe(HEADING[code]);
    expect(JSON.stringify(result)).not.toMatch(/undefined|NaN|\[object/);
  });

  const column = (evidence: Record<string, string | string[]>) =>
    sourceChanges(finding({ code: 'column_removed', subject: { kind: 'column', key: 'orders.amt', dataset: 'orders', field: 'amt', source: 'public.orders' }, evidence }))!;

  it('calls one candidate a likely rename, to be confirmed', () => {
    const r = column({ renameCandidates: ['amount'], storedType: 'numeric' });
    expect(r.changes).toEqual([
      { tone: 'removed', word: 'Removed', name: 'orders.amt', detail: 'numeric · in the table public.orders' },
      { tone: 'new', word: 'New', name: 'orders.amount', detail: 'matching type · not in the semantic model' },
    ]);
    expect(r.note).toBe('Same table and type, one gone and one new: likely a rename. It is a suggestion; you confirm it.');
  });

  it('does not pick one of several candidates', () => {
    const r = column({ renameCandidates: ['amount', 'amt_net'] });
    expect(r.changes.map((c) => c.name)).toEqual(['orders.amt', 'orders.amount', 'orders.amt_net']);
    expect(r.note).toContain('several columns');
    expect(r.note).not.toContain('likely');
  });

  it('says it does not look like a rename with no candidate, and keeps the sentence of the finding when none were looked for', () => {
    expect(column({ renameCandidates: [] }).note).toContain('does not look like a rename');
    expect(column({}).note).toBe('The model uses it and the warehouse no longer has it.');
    expect(column({}).changes).toHaveLength(1);
  });

  it('says from which type to which, or only that it changed', () => {
    const changed = (evidence: Record<string, string>) =>
      sourceChanges(finding({ code: 'column_type_changed', subject: { kind: 'column', key: 'orders.amt' }, evidence }))!.changes[0].detail;
    expect(changed({ storedType: 'integer', liveType: 'text' })).toBe('from integer to text');
    expect(changed({ storedType: 'integer' })).toBe('its type');
  });

  it('separates a removed table from one that is only not visible', () => {
    const removed = (evidence: Record<string, string[] | boolean>) =>
      sourceChanges(finding({ code: 'table_removed', evidence }))!.changes[0];
    expect(removed({ datasets: ['orders'] })).toEqual({ tone: 'removed', word: 'Removed', name: 'public.orders', detail: 'table of the database behind the table orders' });
    expect(removed({ datasets: ['a', 'b'] }).detail).toBe('table of the database behind the tables a and b');
    expect(removed({ existenceConfirmed: false })).toEqual({ tone: 'unknown', word: 'Not visible', name: 'public.orders', detail: 'table of the database' });
  });

  it('lists the hidden columns of a partly readable table and counts the unnamed ones', () => {
    const r = sourceChanges(finding({ code: 'table_unreadable', severity: 'inconclusive', evidence: { partial: true, hiddenColumns: ['a', 'b'], count: 5 } }))!;
    expect(r.changes.map((c) => [c.word, c.name, c.detail])).toEqual([
      ['Not readable', 'public.orders.a', 'column'],
      ['Not readable', 'public.orders.b', 'column'],
    ]);
    expect(r.more).toBe(3);
    const whole = sourceChanges(finding({ code: 'table_unreadable', severity: 'inconclusive' }))!;
    expect(whole.changes).toEqual([{ tone: 'unknown', word: 'Not readable', name: 'public.orders', detail: 'table' }]);
    expect(whole.more).toBe(0);
  });

  it('counts new tables and columns beyond the named ones, and drops the section with no names', () => {
    const tables = sourceChanges(finding({ code: 'new_table', evidence: { tables: ['public.a'], count: 4 } }))!;
    expect(tables.changes[0].name).toBe('public.a');
    expect(tables.more).toBe(3);
    const columns = sourceChanges(finding({ code: 'new_column', subject: { kind: 'dataset', key: 'orders', dataset: 'orders' }, evidence: { columns: ['x'] } }))!;
    expect(columns.changes[0]).toMatchObject({ name: 'orders.x', detail: 'column · not in the semantic model' });
    expect(sourceChanges(finding({ code: 'new_table' }))).toBeNull();
    expect(sourceChanges(finding({ code: 'new_column' }))).toBeNull();
  });
});

describe('impactOf', () => {
  it.each(DOCTOR_FINDING_CODES)('%s: rows for what it affects, each with a count, and no placeholder', (code) => {
    // The one code whose subject chooses the row has its real subject.
    const subject =
      code === 'value_index_field_failed' ? ({ kind: 'field', key: 'orders.status', field: 'status' } as const) : ({ kind: 'ontology', key: 'ontology' } as const);
    const { rows, others } = impactOf(detail({ code, layer: LAYER_OF[code], subject, affects: everything }), ctx);
    expect(rows.map((r) => `${r.layer} · ${r.what}`)).toEqual([
      'Semantic model · 1 field',
      'Semantic model · 1 relationship',
      'Semantic model · 1 metric',
      'Business ontology · 1 concept',
      'Verified queries · 1 query',
      'Stored values · 1 field',
    ]);
    expect(others).toEqual([]);
    expect(JSON.stringify(rows)).not.toMatch(/undefined|NaN|\[object/);
  });

  const states = (over: Parameters<typeof detail>[0]) =>
    Object.fromEntries(impactOf(detail({ affects: everything, ...over }), ctx).rows.map((r) => [r.list, r.state?.text ?? null]));

  it('says broken and will fail for what was removed', () => {
    expect(states({ code: 'column_removed', severity: 'breaking' })).toEqual({
      fields: 'broken',
      relationships: 'broken',
      metrics: 'broken',
      concepts: 'affected',
      verifiedQueries: 'will fail',
      valueIndexFields: 'out of date',
    });
  });

  it('only says "may" for a change that does not remove anything', () => {
    expect(states({ code: 'column_type_changed', severity: 'breaking', subject: { kind: 'column', key: 'orders.amount' } })).toMatchObject({
      fields: 'may fail',
      metrics: 'may fail',
      verifiedQueries: 'may fail',
    });
    expect(Object.values(states({ code: 'relationship_check_failed', severity: 'degraded' }))).toEqual(Array(6).fill('may be affected'));
    expect(Object.values(states({ code: 'graph_unreachable', severity: 'inconclusive' }))).toEqual(Array(6).fill('not checked'));
    expect(Object.values(states({ code: 'new_column', severity: 'info' }))).toEqual(Array(6).fill(null));
  });

  it('says mapping broken for the concept of a broken mapping, also a folded one', () => {
    const broken = finding({ id: 'm', code: 'concept_mapping_broken', subject: { kind: 'concept', key: 'Order' } });
    expect(states({ code: 'table_removed', folded: [broken] }).concepts).toBe('mapping broken');
    expect(states({ code: 'concept_mapping_broken', subject: { kind: 'concept', key: 'Order' } }).concepts).toBe('mapping broken');
  });

  it('states only the subject for a disabled query and a failed value field', () => {
    expect(states({ code: 'verified_query_disabled', severity: 'info', subject: { kind: 'verified_query', key: 'q-1' } })).toMatchObject({ verifiedQueries: 'disabled', fields: null });
    expect(states({ code: 'value_index_field_failed', severity: 'info', subject: { kind: 'field', key: 'orders.status', field: 'status' } })).toMatchObject({
      valueIndexFields: 'values missing',
      fields: null,
    });
  });

  it('lists the subject and the concepts of the group even when `affects` does not', () => {
    const { rows } = impactOf(detail({ code: 'metric_check_failed', subject: { kind: 'metric', key: 'orders::net' }, concepts: ['Order'] }), ctx);
    expect(rows.map((r) => [r.list, r.items.map((i) => i.key)])).toEqual([
      ['metrics', ['orders::net']],
      ['concepts', ['Order']],
    ]);
  });

  it('links each element to its own screen', () => {
    const d = detail({ affects: everything, resolved: { verifiedQueries: [{ id: 'q-1', question: 'How much was sold?' }], concepts: [{ name: 'Order', domain: 'Sales' }] } });
    const items = impactOf(d, ctx).rows.map((r) => [r.items[0].text, r.items[0].to]);
    expect(items).toEqual([
      ['orders.amount', '/semantic-models/sm-1/datasets?dataset=orders&field=orders.amount'],
      ['o_to_c', '/semantic-models/sm-1/relationships?element=o_to_c'],
      ['net', '/semantic-models/sm-1/metrics?element=orders%3A%3Anet'],
      ['Order (Sales)', '/ontologies/onto-1?concept=Order&tab=data'],
      ['How much was sold?', '/ontologies/onto-1?section=verified&query=q-1'],
      ['orders.status', '/semantic-models/sm-1/datasets?dataset=orders&field=orders.status'],
    ]);
  });

  it('gives no model link without semantic_models:read, and none for what no longer exists', () => {
    const d = detail({ affects: everything });
    const rows = impactOf(d, { ...ctx, hasPermission: (p) => p !== 'semantic_models:read' }).rows;
    const by = Object.fromEntries(rows.map((r) => [r.list, r.items[0]]));
    for (const list of ['fields', 'relationships', 'metrics', 'valueIndexFields', 'concepts', 'verifiedQueries']) expect(by[list].to).toBeNull();
    expect(by.verifiedQueries.text).toBe('A verified query that no longer exists');
    expect(by.concepts.text).toBe('Order');
  });

  it('splits dataset and field when either name holds a dot', () => {
    const { rows } = impactOf(detail({ affects: affects({ fields: [{ kind: 'field', key: 'sales.eu.net.amount', name: 'net.amount' }] }) }), ctx);
    expect(rows[0].items[0].to).toBe('/semantic-models/sm-1/datasets?dataset=sales.eu&field=sales.eu.net.amount');
  });

  it('puts a folded finding on the row of its element, first in the row, and the rest under "others"', () => {
    const onMetric = finding({ id: 'a', code: 'metric_unresolved', subject: { kind: 'metric', key: 'orders::b' } });
    const onDataset = finding({ id: 'b', code: 'table_removed', subject: { kind: 'dataset', key: 'gone', dataset: 'gone' } });
    const { rows, others } = impactOf(
      detail({ affects: affects({ metrics: [ref('metric', 'orders::a', 'a'), ref('metric', 'orders::b', 'b')] }), folded: [onMetric, onDataset] }),
      ctx,
    );
    expect(rows[0].items.map((i) => [i.key, i.explained.length])).toEqual([
      ['orders::b', 1],
      ['orders::a', 0],
    ]);
    expect(others.map((o) => o.id)).toEqual(['b']);
  });

  it('keeps a folded value-index failure on the stored values row, not the field row', () => {
    const failed = finding({ id: 'v', code: 'value_index_field_failed', severity: 'info', subject: { kind: 'field', key: 'orders.status', field: 'status' } });
    const { rows, others } = impactOf(detail({ affects: everything, folded: [failed] }), ctx);
    expect(rows.find((r) => r.list === 'valueIndexFields')!.items[0].explained).toHaveLength(1);
    expect(rows.find((r) => r.list === 'fields')!.items[0].explained).toHaveLength(0);
    expect(others).toEqual([]);
  });

  it('has no row for a finding that affects nothing', () => {
    expect(impactOf(detail({ subject: { kind: 'ontology', key: 'ontology' } }), ctx)).toEqual({ rows: [], others: [] });
  });

  it('links no model element when the reader has no access to the model, and keeps the ontology links', () => {
    const d = detail({ affects: everything, resolved: { verifiedQueries: [{ id: 'q-1', question: 'How much was sold?' }], concepts: [{ name: 'Order', domain: 'Sales' }] } });
    const { rows } = impactOf(d, { ontologyId: 'onto-1', hasPermission: () => true });
    expect(rows.map((r) => [r.items[0].text, r.items[0].to])).toEqual([
      ['orders.amount', null],
      ['o_to_c', null],
      ['net', null],
      ['Order (Sales)', '/ontologies/onto-1?concept=Order&tab=data'],
      ['How much was sold?', '/ontologies/onto-1?section=verified&query=q-1'],
      ['orders.status', null],
    ]);
  });
});
