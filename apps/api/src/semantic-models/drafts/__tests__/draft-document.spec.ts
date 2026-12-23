import { shopModel } from '../../elements/__tests__/fixtures';
import {
  fitDatasets,
  freeName,
  mergeSynonyms,
  readsStoredSource,
  resolveDataset,
  setAiContext,
  setRelationshipDescription,
  withUnsavedDataset,
} from '../draft-document';

describe('draft document helpers (SMA.4)', () => {
  it('suffixes a taken name, letter case ignored', () => {
    expect(freeName('a', [])).toBe('a');
    expect(freeName('Revenue', ['revenue', 'REVENUE_2'])).toBe('Revenue_3');
  });

  it('puts the unsaved dataset in a copy, in place of one of the same name', () => {
    const doc = shopModel();
    const before = JSON.stringify(doc);
    expect(withUnsavedDataset(doc, null)).toBe(doc);
    const replaced: any = withUnsavedDataset(doc, { name: 'ORDERS', fields: [] });
    expect(replaced.semantic_model[0].datasets.map((d: any) => d.name)).toEqual(['customers', 'ORDERS', 'notes']);
    const added: any = withUnsavedDataset(doc, { name: 'returns', fields: [] });
    expect(added.semantic_model[0].datasets).toHaveLength(4);
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('resolves a dataset ignoring letter case, exact name first', () => {
    const doc = shopModel();
    expect(resolveDataset(doc, 'Orders')?.name).toBe('orders');
    expect(resolveDataset(doc, 'nothing')).toBeUndefined();
  });

  it('holds stored evidence only while the source is the same', () => {
    const doc = shopModel();
    expect(readsStoredSource(doc, { source: 'DB.public.orders' }, 'orders')).toBe(true);
    expect(readsStoredSource(doc, { source: 'db.public.other' }, 'orders')).toBe(false);
    expect(readsStoredSource(doc, { source: 'db.public.orders' }, 'returns')).toBe(false);
  });

  it('writes synonyms, ai_context and relationship descriptions without losing text', () => {
    expect(mergeSynonyms({ ai_context: { synonyms: ['sales'] } }, ['Sales', 'revenue', 'amount'], 'amount')).toEqual(['sales', 'revenue']);
    const plain: any = { ai_context: 'note' };
    setAiContext(plain, { synonyms: [] });
    expect(plain.ai_context).toEqual({ instructions: 'note', synonyms: [] });
    const none: any = {};
    setAiContext(none, {});
    expect(none).toEqual({});
    const rel: any = { ai_context: { notes: 'old', keep: 1 } };
    setRelationshipDescription(rel, 'new');
    expect(rel.ai_context).toEqual({ keep: 1, instructions: 'new' });
  });

  it('fits datasets to the budget: required first, then by score, in document order', () => {
    const list = ['a', 'b', 'c', 'd'].map((name) => ({ name }));
    const render = () => 'x'.repeat(400);
    const score = (d: { name: string }) => (d.name === 'd' ? 5 : 0);
    const none = fitDatasets(list, render, new Set(['b']), score, 0);
    expect(none.included.map((d) => d.name)).toEqual(['b']);
    expect(none.omitted.map((d) => d.name)).toEqual(['a', 'c', 'd']);
    const some = fitDatasets(list, render, new Set(['b']), score, 250);
    expect(some.included.map((d) => d.name)).toEqual(['b', 'd']);
    expect(fitDatasets(list, render, new Set(), score, 100_000).omitted).toEqual([]);
  });
});
