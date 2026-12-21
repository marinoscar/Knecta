import { describe, it, expect } from 'vitest';
import {
  applyDatasetEdit,
  applyFieldEdit,
  datasetView,
  fieldEvidenceLines,
  fieldPointer,
  fieldValues,
  findField,
  knectaValue,
  replaceField,
  uniqueKeyBasis,
} from '../datasetDocument';
import { fragmentProblems } from '../ossieProblems';

const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });

function doc(): any {
  return {
    semantic_model: [
      {
        name: 'm',
        datasets: [
          { name: 'a', source: 'db.a', fields: [] },
          {
            name: 'orders',
            source: 'db.public.orders',
            label: 'Old label',
            ai_context: 'Legacy instructions',
            fields: [
              { name: 'id', expression: expr('id'), ai_context: { data_type: 'integer', synonyms: ['key'] } },
              { name: 'note', expression: expr('note') },
            ],
          },
        ],
      },
    ],
  };
}

describe('datasetDocument', () => {
  it('finds a field and its pointer; null for an unknown key', () => {
    expect(findField(doc(), 'orders.note')).toMatchObject({ name: 'note' });
    expect(fieldPointer(doc(), 'orders.note')).toBe('/semantic_model/0/datasets/1/fields/1');
    expect(findField(doc(), 'orders.nope')).toBeNull();
    expect(findField(doc(), 'orders')).toBeNull();
  });

  it('reads Knecta values from the pre-SMQ.4 places and a string ai_context as instructions', () => {
    const view = datasetView(doc().semantic_model[0].datasets[1], 'orders');
    expect(view).toMatchObject({ label: 'Old label', instructions: 'Legacy instructions', synonyms: [] });
    expect(fieldValues(findField(doc(), 'orders.id'))).toMatchObject({ dataType: 'integer', synonyms: ['key'], expression: 'id', isTime: false });
  });

  it('writes a dataset edit, moving the label into the Knecta extension, and leaves the input alone', () => {
    const input = doc();
    const next = applyDatasetEdit(input, 'orders', { label: 'Orders', description: 'All orders', synonyms: ['sales', ' Sales ', ''], instructions: '' });
    const ds = next.semantic_model[0].datasets[1];
    expect(ds.label).toBeUndefined();
    expect(knectaValue(ds, 'label')).toBe('Orders');
    expect(ds.description).toBe('All orders');
    expect(ds.ai_context).toEqual({ synonyms: ['sales'] });
    expect(input.semantic_model[0].datasets[1].label).toBe('Old label');
  });

  it('writes a field edit; the datatype only when the catalog gave none', () => {
    const v = { ...fieldValues(findField(doc(), 'orders.note')), dataType: 'text', isTime: true, examples: ['a', ' '] };
    const note = applyFieldEdit(doc(), 'orders.note', v).semantic_model[0].datasets[1].fields[1];
    expect(knectaValue(note, 'data_type')).toBe('text');
    expect(note.dimension).toEqual({ is_time: true });
    expect(note.ai_context).toEqual({ examples: ['a'] });
    const id = applyFieldEdit(doc(), 'orders.id', { ...fieldValues(findField(doc(), 'orders.id')), dataType: 'text' }).semantic_model[0].datasets[1].fields[0];
    expect(knectaValue(id, 'data_type')).toBe('integer');
  });

  it('replaces a field fragment in place', () => {
    const next = replaceField(doc(), 'orders.note', { name: 'memo', expression: expr('note') });
    expect(next.semantic_model[0].datasets[1].fields[1].name).toBe('memo');
  });

  it('tells how a unique key is known and words the field evidence without values', () => {
    const ev = { uniqueKeys: [{ columns: ['code'], basis: 'declared' }, { columns: ['ref'], basis: 'sample' }] };
    expect(uniqueKeyBasis(ev, ['CODE'])).toBe('declared');
    expect(uniqueKeyBasis(ev, ['ref'])).toBe('sample');
    expect(uniqueKeyBasis(ev, ['other'])).toBeNull();
    expect(uniqueKeyBasis(null, ['code'])).toBeNull();
    expect(fieldEvidenceLines({ distinctCount: 1096, emptyShare: 0.004, sampledRows: 1000, isUnique: true, dateFormat: 'YYYY-MM-DD' })).toEqual([
      { label: 'Distinct values', value: '1,096' },
      { label: 'Empty', value: '<1%' },
      { label: 'Unique', value: 'in every profiled row' },
      { label: 'Date format', value: 'YYYY-MM-DD' },
      { label: 'Rows profiled', value: '1,000' },
    ]);
    expect(fieldEvidenceLines({})).toEqual([]);
  });

  it('maps schema problems onto the fragment, relative to it', () => {
    const problems = fragmentProblems(
      { fatalIssues: ['Broken'], problems: [{ pointer: '/semantic_model/0/datasets/1/fields/1/label', message: 'must be string' }, { pointer: '/semantic_model/0/name', message: 'x' }] },
      '/semantic_model/0/datasets/1/fields/1',
      'orders.note',
    );
    expect(problems.map((p) => [p.concept, p.conceptPath])).toEqual([
      ['the model', undefined],
      ['orders.note', '/label'],
      ['/semantic_model/0/name', undefined],
    ]);
  });
});
