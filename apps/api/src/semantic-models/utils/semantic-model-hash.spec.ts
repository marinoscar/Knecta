import {
  canonicalJson,
  hashSemanticModel,
  hashVerifiedExamples,
  isOutOfDate,
} from './semantic-model-hash';
import { buildOsiModel } from '../../benchmarks/packs/knecta-fixture/osi-model';

const model = () => ({
  semantic_model: [
    {
      name: 'm',
      description: 'd',
      datasets: [
        {
          name: 'orders',
          source: 'db.s.orders',
          primary_key: ['order_id', 'line'],
          fields: [
            { name: 'a', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'a' }] }, ai_context: { synonyms: ['x', 'y'] } },
            { name: 'b', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'b' }] } },
          ],
        },
        { name: 'customers', source: 'db.s.customers', fields: [] },
      ],
      relationships: [
        { name: 'r1', from: 'orders', to: 'customers', from_columns: ['c1', 'c2'], to_columns: ['k1', 'k2'] },
        { name: 'r0', from: 'orders', to: 'customers', from_columns: ['c'], to_columns: ['k'] },
      ],
      metrics: [{ name: 'm1', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(a)' }] } }],
    },
  ],
});

describe('hashSemanticModel', () => {
  it('is a sha256 of the canonical JSON and stable', () => {
    expect(hashSemanticModel(model())).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(hashSemanticModel(model())).toBe(hashSemanticModel(model()));
  });

  it('ignores key order', () => {
    const m = model();
    const reordered = JSON.parse(JSON.stringify(m), (_k, v) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).reverse())
        : v,
    );
    expect(Object.keys(reordered.semantic_model[0])[0]).not.toBe(Object.keys(m.semantic_model[0])[0]);
    expect(hashSemanticModel(reordered)).toBe(hashSemanticModel(m));
  });

  it('ignores the order of datasets, fields, relationships, metrics and synonyms', () => {
    const m = model();
    const def = m.semantic_model[0];
    def.datasets.reverse();
    def.datasets[1].fields!.reverse();
    def.relationships.reverse();
    (def.datasets[1].fields![1].ai_context as any).synonyms.reverse();
    expect(hashSemanticModel(m)).toBe(hashSemanticModel(model()));
  });

  it('keeps the order of key columns, where position matters', () => {
    const m = model();
    m.semantic_model[0].datasets[0].primary_key!.reverse();
    expect(hashSemanticModel(m)).not.toBe(hashSemanticModel(model()));

    const r = model();
    r.semantic_model[0].relationships[0].from_columns.reverse();
    expect(hashSemanticModel(r)).not.toBe(hashSemanticModel(model()));
  });

  it('changes when a value changes', () => {
    const m = model();
    m.semantic_model[0].datasets[0].fields![0].name = 'a2';
    expect(hashSemanticModel(m)).not.toBe(hashSemanticModel(model()));
    const d = model();
    d.semantic_model[0].description = 'other';
    expect(hashSemanticModel(d)).not.toBe(hashSemanticModel(model()));
  });

  it('drops undefined members', () => {
    const m: any = model();
    m.semantic_model[0].ai_context = undefined;
    expect(hashSemanticModel(m)).toBe(hashSemanticModel(model()));
  });

  it('hashes the gold model of the built-in pack the same after a JSON round trip (as stored in PostgreSQL)', () => {
    const gold = buildOsiModel();
    expect(hashSemanticModel(JSON.parse(JSON.stringify(gold)))).toBe(hashSemanticModel(gold));
  });

  it('canonical JSON sorts keys', () => {
    expect(canonicalJson({ b: 1, a: { d: 1, c: 2 } })).toBe('{"a":{"c":2,"d":1},"b":1}');
  });
});

describe('hashVerifiedExamples', () => {
  const examples = [
    { question: 'How many orders?', sql: 'SELECT COUNT(*) FROM o', notes: 'n' },
    { question: 'Top store?', sql: 'SELECT 1' },
  ];

  it('ignores order, surrounding spaces and a trailing semicolon', () => {
    expect(
      hashVerifiedExamples([
        { question: ' Top store? ', sql: 'SELECT 1;', notes: null, status: 'active' },
        { question: 'How many orders?', sql: 'SELECT COUNT(*) FROM o', notes: 'n ' },
      ]),
    ).toBe(hashVerifiedExamples(examples));
  });

  it('changes with the SQL, the notes or the status', () => {
    const base = hashVerifiedExamples(examples);
    expect(hashVerifiedExamples([{ ...examples[0], sql: 'SELECT 2' }, examples[1]])).not.toBe(base);
    expect(hashVerifiedExamples([{ ...examples[0], notes: null }, examples[1]])).not.toBe(base);
    expect(hashVerifiedExamples([{ ...examples[0], status: 'disabled' }, examples[1]])).not.toBe(base);
    expect(hashVerifiedExamples([examples[0]])).not.toBe(base);
  });
});

describe('isOutOfDate', () => {
  const model = { semantic_model: [{ name: 'm', datasets: [{ name: 'orders', source: 'db.sales.orders' }] }] };

  it('is false for the hash of the model as it is now', () => {
    expect(isOutOfDate(hashSemanticModel(model), model)).toBe(false);
  });

  it('is true when the model changed since the build', () => {
    const changed = { semantic_model: [{ name: 'm', datasets: [{ name: 'orders', source: 'db.sales.orders_v2' }] }] };
    expect(isOutOfDate(hashSemanticModel(model), changed)).toBe(true);
  });

  it.each([null, ''])('is false when no hash was recorded (%p): unknown, not out of date', (hash) => {
    expect(isOutOfDate(hash, model)).toBe(false);
  });
});
