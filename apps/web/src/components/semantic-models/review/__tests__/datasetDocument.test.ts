import { describe, it, expect } from 'vitest';
import {
  applyFieldEdit,
  applyModelContextEdit,
  datasetView,
  fieldEvidenceLines,
  fieldPointer,
  fieldValues,
  findField,
  knectaValue,
  modelContextValues,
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
    const ev = { uniqueKeys: [{ columns: ['code'], basis: 'declared' }, { columns: ['ref'], basis: 'sample' }, { columns: ['number'], basis: 'full' }, { columns: ['odd'], basis: 'guess' }] };
    expect(uniqueKeyBasis(ev, ['CODE'])).toBe('declared');
    expect(uniqueKeyBasis(ev, ['ref'])).toBe('sample');
    expect(uniqueKeyBasis(ev, ['number'])).toBe('full');
    expect(uniqueKeyBasis(ev, ['odd'])).toBeNull();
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

describe('the model\'s own ai_context (#1223)', () => {
  const withContext = (ai_context: unknown): any => ({ version: '0.1.1', semantic_model: [{ name: 'm', datasets: [], ai_context }] });
  const contextOf = (d: any) => d.semantic_model[0].ai_context;

  it('reads instructions and examples; a plain text is the instructions', () => {
    expect(modelContextValues(withContext('Amounts are in USD.'))).toEqual({ instructions: 'Amounts are in USD.', examples: [] });
    expect(modelContextValues(withContext({ instructions: 'USD.', examples: ['A?', '  ', 7] }))).toEqual({ instructions: 'USD.', examples: ['A?'] });
    expect(modelContextValues(withContext(undefined))).toEqual({ instructions: '', examples: [] });
    const plain = applyModelContextEdit(withContext('Amounts are in USD.'), { examples: ['A?'] });
    expect(contextOf(plain)).toEqual({ instructions: 'Amounts are in USD.', examples: ['A?'] });
  });

  it('changes only instructions and examples; synonyms, other keys and the document stay', () => {
    const d = withContext({ instructions: 'Old', examples: ['A?'], synonyms: ['retail'], owner: { team: 'x' } });
    d.semantic_model[0].datasets = [{ name: 'orders', source: 'db.orders' }];
    d.extra = 1;
    const before = JSON.parse(JSON.stringify(d));
    const next: any = applyModelContextEdit(d, { instructions: '  New  ', examples: [' B? ', ''] });
    expect(contextOf(next)).toEqual({ instructions: 'New', examples: ['B?'], synonyms: ['retail'], owner: { team: 'x' } });
    expect({ ...next, semantic_model: [{ ...next.semantic_model[0], ai_context: contextOf(before) }] }).toEqual(before);
    expect(d).toEqual(before);
  });

  it('removes emptied values, and an ai_context left with no key', () => {
    const d = withContext({ instructions: 'Old', examples: ['A?'], synonyms: ['retail'] });
    expect(contextOf(applyModelContextEdit(d, { instructions: ' ', examples: [] }))).toEqual({ synonyms: ['retail'] });
    const cleared: any = applyModelContextEdit(withContext({ instructions: 'Old', examples: ['A?'] }), { instructions: '', examples: [] });
    expect(cleared.semantic_model[0]).not.toHaveProperty('ai_context');
    expect(applyModelContextEdit(withContext('Old'), { instructions: '' })).toEqual({ version: '0.1.1', semantic_model: [{ name: 'm', datasets: [] }] });
  });

  it('keeps an example that is not a text while the examples are not edited', () => {
    const next = applyModelContextEdit(withContext({ examples: ['A?', 7] }), { instructions: 'New' });
    expect(contextOf(next)).toEqual({ examples: ['A?', 7], instructions: 'New' });
  });

  it('refuses a document with no semantic model', () => {
    expect(() => applyModelContextEdit({}, { instructions: 'x' })).toThrow();
  });
});
