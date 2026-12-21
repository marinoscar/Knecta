import { diffSemanticModels, diffVerifiedExamples } from './suite-changes';
import { buildOsiModel } from '../packs/knecta-fixture/osi-model';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

describe('diffSemanticModels', () => {
  it('finds nothing between the gold model and itself, whatever the order', () => {
    const gold = buildOsiModel();
    const shuffled: any = clone(gold);
    shuffled.semantic_model[0].datasets.reverse();
    shuffled.semantic_model[0].relationships.reverse();
    shuffled.semantic_model[0].datasets[0].fields.reverse();
    expect(diffSemanticModels(gold, shuffled)).toEqual([]);
  });

  it('lists one entry per changed, added or removed element with factory and current values', () => {
    const gold = buildOsiModel();
    const edited: any = clone(gold);
    const def = edited.semantic_model[0];
    const ds = def.datasets[0];
    ds.description = 'changed';
    const field = ds.fields[0];
    field.label = 'New label';
    const removedRel = def.relationships.pop();
    def.metrics.push({ name: 'new_metric', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'COUNT(*)' }] } });
    def.description = 'model text';

    const changes = diffSemanticModels(gold, edited);
    expect(changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'model', change: 'changed' }),
        expect.objectContaining({ kind: 'dataset', name: ds.name, change: 'changed' }),
        expect.objectContaining({ kind: 'field', name: `${ds.name}.${field.name}`, change: 'changed' }),
        expect.objectContaining({ kind: 'relationship', name: removedRel.name, change: 'removed', current: null }),
        expect.objectContaining({ kind: 'metric', name: 'new_metric', change: 'added', factory: null }),
      ]),
    );
    expect(changes).toHaveLength(5);
    const dsChange = changes.find((c) => c.kind === 'dataset')!;
    expect((dsChange.current as any).description).toBe('changed');
    expect((dsChange.current as any).fields).toBeUndefined(); // fields are reported one by one
  });

  it('a missing model reads as every element removed', () => {
    const changes = diffSemanticModels(buildOsiModel(), null);
    expect(changes.filter((c) => c.kind === 'dataset')).toHaveLength(13);
    expect(changes.every((c) => c.change === 'removed' || c.kind === 'model')).toBe(true);
  });
});

describe('diffVerifiedExamples', () => {
  const factory = [
    { question: 'How many orders?', sql: 'SELECT 1' },
    { question: 'Top store?', sql: 'SELECT 2' },
  ];

  it('ignores order, surrounding spaces and a trailing semicolon', () => {
    expect(diffVerifiedExamples(factory, [factory[1], { question: ' How many orders? ', sql: 'SELECT 1;', status: 'active' }])).toEqual([]);
  });

  it('matches by question regardless of case and punctuation, and reports the wording change', () => {
    const changes = diffVerifiedExamples(factory, [{ question: 'how many orders', sql: 'SELECT 1' }, factory[1]]);
    expect(changes).toEqual([expect.objectContaining({ kind: 'verified_example', change: 'changed', name: 'how many orders' })]);
  });

  it('reports changed, removed and added examples', () => {
    const changes = diffVerifiedExamples(factory, [
      { question: 'How many orders?', sql: 'SELECT 1', status: 'disabled' },
      { question: 'New one?', sql: 'SELECT 3' },
    ]);
    expect(changes.map((c) => `${c.change}:${c.name}`).sort()).toEqual(
      ['added:New one?', 'changed:How many orders?', 'removed:Top store?'].sort(),
    );
  });
});
