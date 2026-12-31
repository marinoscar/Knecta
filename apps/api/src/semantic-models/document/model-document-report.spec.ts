import { OTHER_DETAILS, documentChanges, documentReport } from './model-document-report';

const field = (name: string, extra: object = {}) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] }, ...extra });
const model = (datasets: object[]) => ({ version: '0.1.1', semantic_model: [{ name: 'sales', datasets }] });
const orders = (fields: object[], extra: object = {}) => ({ name: 'orders', source: 'shop.public.orders', fields, ...extra });

describe('the report of a semantic model document (#1536)', () => {
  it('names each change with its title and the columns a workbook would show', () => {
    const before = model([orders([field('id'), field('total')])]);
    const after = model([orders([field('id', { custom_extensions: [{ vendor_name: 'DBT', data: 'x' }] })], { description: 'All orders' })]);
    expect(documentChanges(before, after).map(({ kind, title, change, fields, row }) => ({ kind, title, change, fields, row }))).toEqual([
      { kind: 'dataset', title: 'orders', change: 'changed', fields: ['Description'], row: null },
      { kind: 'field', title: 'orders › id', change: 'changed', fields: [OTHER_DETAILS], row: null },
      { kind: 'field', title: 'orders › total', change: 'removed', fields: [], row: null },
    ]);
  });

  it('is not valid with an error, and then lists no change', () => {
    const report = documentReport({
      mode: 'merge',
      fileName: 'a.yaml',
      modelName: 'sales',
      before: null,
      after: null,
      problems: [{ severity: 'error', code: 'MODEL_INVALID', sheet: null, row: null, column: null, message: 'No source' }],
    });
    expect(report).toMatchObject({ valid: false, changesTotal: 0, problemsTotal: 1, outdated: null });
  });
});
