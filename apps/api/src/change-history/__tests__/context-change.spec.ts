import { contextChangeOf } from '../context-change';
import { summaryOf } from '../diff';
import type { ChangeItemData, ElementSide } from '../change-types';

const side = (kind: 'text' | 'file', title: string): ElementSide => ({ fragment: { kind, title, text: `secret text of ${title}` }, row: null });
const item = (before: ElementSide | null, after: ElementSide | null, kind: ChangeItemData['kind'] = 'context'): ChangeItemData =>
  ({
    kind,
    lineageId: 'l',
    elementId: 'e',
    parentLineageId: null,
    key: after?.fragment?.title ?? before?.fragment?.title ?? '',
    previousKey: null,
    change: before ? (after ? 'changed' : 'removed') : 'added',
    fields: [],
    before,
    after,
  }) as unknown as ChangeItemData;
const none = { notesAdded: 0, notesChanged: 0, notesRemoved: 0, filesAdded: 0, filesReplaced: 0, filesRemoved: 0 };

describe('the counts of a context change in the history (SCE.7, #1341)', () => {
  it('counts notes and files added, changed or replaced, and removed', () => {
    const counts = contextChangeOf([
      item(null, side('text', 'a')),
      item(side('text', 'b'), side('text', 'b')),
      item(side('text', 'c'), null),
      item(null, side('file', 'new.md')),
      item(side('file', 'x.md'), side('file', 'y.md')),
      item(side('file', 'old.md'), null),
    ]);
    expect(counts).toEqual({ notesAdded: 1, notesChanged: 1, notesRemoved: 1, filesAdded: 1, filesReplaced: 1, filesRemoved: 1 });
  });

  it('takes a removed and an added file of the same name, without case, as one replaced', () => {
    const items = [item(side('file', 'Dictionary.MD'), null), item(null, side('file', 'dictionary.md'))];
    expect(contextChangeOf(items)).toEqual({ ...none, filesReplaced: 1 });
  });

  it('is absent when no part changed', () => {
    expect(contextChangeOf([])).toBeUndefined();
    expect(contextChangeOf([item(side('text', 'a'), side('text', 'a'), 'dataset')])).toBeUndefined();
    expect(summaryOf([item(side('text', 'a'), side('text', 'a'), 'dataset')])).not.toHaveProperty('contextChange');
  });

  it('puts counts, never a title or a text, in the summary of a version', () => {
    const { contextChange } = summaryOf([item(null, side('file', 'payroll.md'))]);
    expect(contextChange).toEqual({ ...none, filesAdded: 1 });
    expect(JSON.stringify(contextChange)).not.toMatch(/payroll|secret/);
  });
});
