import { countChanges, orderChanges, orderProblems, placeProblems, type ReportChange } from '../model-report';

const change = (kind: ReportChange['kind'], key: string, what: ReportChange['change'], changedSince = false): ReportChange => ({
  kind,
  key,
  change: what,
  fields: [],
  sheet: 'Fields',
  row: 6,
  title: key,
  changedSince,
});

const document = {
  version: '0.1.1',
  semantic_model: [
    {
      name: 'shop',
      datasets: [
        {
          name: 'orders',
          source: 'shop.public.orders',
          fields: ['id', 'year'].map((name) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } })),
          metrics: [{ name: 'count' }],
        },
      ],
    },
  ],
};

describe('the report of a workbook check (#1262)', () => {
  it('counts by kind, with what stays as it is', () => {
    const counts = countChanges(document, [change('field', 'orders.id', 'changed'), change('field', 'orders.total', 'added')]);

    expect(counts.field).toEqual({ added: 1, changed: 1, renamed: 0, removed: 0, unchanged: 1 });
    expect(counts.dataset).toEqual({ added: 0, changed: 0, renamed: 0, removed: 0, unchanged: 1 });
    expect(counts.domain.unchanged).toBe(0);
  });

  it('lists removals first, then what was also changed in Knecta, then the rest; errors before warnings', () => {
    const ordered = orderChanges([
      change('field', 'a', 'changed'),
      change('field', 'b', 'changed', true),
      change('field', 'c', 'removed'),
    ]);
    expect(ordered.map((c) => c.key)).toEqual(['c', 'b', 'a']);
    const problem = (severity: 'error' | 'warning') => ({ severity, code: severity, sheet: null, row: null, column: null, message: '' });
    expect(orderProblems([problem('warning'), problem('error')]).map((p) => p.severity)).toEqual(['error', 'warning']);
  });

  it('places a problem of the import checks at the row of its element, and names one that has no row', () => {
    const overlay = {
      document,
      origin: new Map([['field:orders.year', { sheet: 'Fields', row: 9 }]]),
      problems: [],
    };
    const at = (pointer: string, message: string) => ({ source: 'knecta' as const, severity: 'error' as const, pointer, message });

    const placed = placeProblems(
      [
        at('/semantic_model/0/datasets/0/fields/1', 'Dataset[0] "orders".fields[1] "year": no expression'),
        at('/semantic_model/0/datasets/0/fields/0', 'has no expression'),
        { ...at('', 'The model has no datasets'), source: 'ossie' as const },
      ],
      overlay,
    );

    expect(placed).toEqual([
      { severity: 'error', code: 'MODEL_INVALID', sheet: 'Fields', row: 9, column: null, message: 'no expression' },
      { severity: 'error', code: 'MODEL_INVALID', sheet: 'Fields', row: null, column: null, message: 'Field “orders.id”: has no expression' },
      { severity: 'error', code: 'SCHEMA_INVALID', sheet: null, row: null, column: null, message: 'The model has no datasets' },
    ]);
  });
});
