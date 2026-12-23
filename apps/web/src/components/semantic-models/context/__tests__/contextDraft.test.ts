import { describe, it, expect, vi } from 'vitest';
import { joinContextParts } from '../../../../../../api/src/semantic-models/context/context-parts';
import { countWords, createContextDraft, draftOfText, joinParts, type DraftSource } from '../contextDraft';

const text = (over: Partial<DraftSource> = {}): DraftSource => ({ kind: 'text', title: '', text: 'Main.', ...over });
const file = (title: string, over: Partial<DraftSource> = {}): DraftSource => ({ kind: 'file', title, text: `about ${title}`, ...over });

describe('context draft', () => {
  it('takes the first untitled text as the main text and keeps order and ids', () => {
    const source = [
      file('a.md', { id: '1' }),
      text({ id: '2', title: 'Glossary', text: 'Titled.' }),
      text({ id: '3', text: 'Main.' }),
      text({ id: '4', text: 'Second untitled.' }),
    ];
    const draft = createContextDraft(source);
    expect(draft.text()).toBe('Main.');
    expect(draft.added().map((p) => p.id)).toEqual(['1', '2', '4']);
    expect(draft.parts()).toEqual(source);
    draft.setText('Changed.');
    expect(draft.parts()).toEqual([source[0], source[1], { ...source[2], text: 'Changed.' }, source[3]]);
  });

  it('keeps the place of the main text when a part before it is removed', () => {
    const draft = createContextDraft([file('a.md'), file('b.md'), text(), file('c.md')]);
    draft.remove(draft.added()[0].key);
    expect(draft.parts().map((p) => p.title)).toEqual(['b.md', '', 'c.md']);
  });

  it('puts the main text first when there was none, and leaves a blank one out', () => {
    const draft = createContextDraft([file('a.md', { id: '1' })]);
    expect(draft.text()).toBe('');
    expect(draft.parts()).toEqual([file('a.md', { id: '1' })]);
    draft.setText('  \n ');
    expect(draft.parts()).toHaveLength(1);
    draft.setText('Now written.');
    expect(draft.parts()).toEqual([text({ text: 'Now written.' }), file('a.md', { id: '1' })]);
  });

  it('says who added a part, and counts its words', () => {
    const draft = createContextDraft([file('a.md', { addedBy: { name: 'María López' } }), file('b.md')]);
    draft.addFile('c.md', ' one  two\nthree ');
    expect(draft.added().map((p) => [p.addedBy, p.words])).toEqual([['María López', 2], [null, 2], ['you', 3]]);
    expect(countWords('')).toBe(0);
  });

  it('tells its listeners only of real changes', () => {
    const draft = draftOfText('a');
    const listener = vi.fn();
    const stop = draft.subscribe(listener);
    draft.setText('a');
    draft.remove('nothing');
    expect(listener).not.toHaveBeenCalled();
    draft.setText('ab');
    expect(draft.version()).toBe(1);
    stop();
    draft.setText('abc');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(draftOfText(null).parts()).toEqual([]);
  });

  it('skips the same file again, and renames another text under a taken name', () => {
    const draft = createContextDraft();
    expect(draft.addFile('glossary.md', 'one')).toBe('glossary.md');
    expect(draft.addFile('glossary.md', 'one')).toBeNull();
    expect(draft.addFile('glossary.md', 'two')).toBe('glossary (2).md');
    expect(draft.addFile('notes', 'x')).toBe('notes');
    expect(draft.addFile('notes', 'y')).toBe('notes (2)');
    expect(draft.added().map((p) => p.title)).toEqual(['glossary.md', 'glossary (2).md', 'notes', 'notes (2)']);
  });

  it('skips a file that is already there under the new name it was given', () => {
    const draft = createContextDraft();
    draft.addFile('glossary.md', 'one');
    draft.addFile('glossary.md', 'two');
    // The second glossary.md is picked again: the same file, the same text
    expect(draft.addFile('glossary.md', 'two')).toBeNull();
    expect(draft.added()).toHaveLength(2);
  });

  it('adds a file with another name and the same text', () => {
    const draft = createContextDraft();
    draft.addFile('glossary.md', 'one');
    for (const name of ['glossary (old).md', 'glossary.txt', 'glossary']) expect(draft.addFile(name, 'one')).toBe(name);
    expect(draft.added()).toHaveLength(4);
  });

  it.each([
    ['nothing', []],
    ['one text', [text({ text: '  padded  ' })]],
    ['blank parts', [text({ text: ' \n ' }), file('a.md', { text: '' })]],
    ['texts and files', [text(), file('a.md'), text({ title: 'Glossary' }), file('  two \n  lines  .md ', { text: '\nbody\n' })]],
  ])('joins %s exactly as the API does', (_name, parts) => {
    expect(joinParts(parts)).toBe(joinContextParts(parts) ?? '');
  });
});
