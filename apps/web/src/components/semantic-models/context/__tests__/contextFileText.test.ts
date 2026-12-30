/** The words about a file of a generation context (#1337). */
import { describe, expect, it } from 'vitest';
import type { ContextReadCode } from '../../../../services/semanticModelSuggestions';
import { createContextDraft, type AddedPart, type DraftSource } from '../contextDraft';
import { fileSize, fileState, partName, uploadHint, uploadRefusal } from '../contextFileText';

const stored = (over: Partial<DraftSource>): AddedPart =>
  createContextDraft([{ id: 'p', kind: 'file', title: 'a.pdf', text: '', fileName: 'a.pdf', readStatus: 'read', ...over }]).added()[0];

describe('the size of a file', () => {
  it.each([
    [{ pages: 214, words: 9000, bytes: 4096 }, '214 pages'],
    [{ pages: 1 }, '1 page'],
    [{ words: 18400, bytes: 4096 }, '18,400 words'],
    [{ words: 1 }, '1 word'],
    [{ words: 0, bytes: 4096 }, '0 words'],
    [{ bytes: 2048 }, /^2(\.0)? KB$/],
    // A file from before the API read files: its words are counted here
    [{ fileName: null, readStatus: null, text: 'one two three' }, '3 words'],
  ])('of %o is pages, else words, else the size', (facts, expected) => {
    expect(fileSize(stored(facts))).toMatch(expected instanceof RegExp ? expected : new RegExp(`^${expected}$`));
  });
});

describe('the state of a file', () => {
  it.each<[ContextReadCode, RegExp]>([
    ['NO_TEXT', /holds pictures of pages, not text/],
    ['ENCRYPTED', /protected with a password/],
    ['TOO_LARGE', /larger than Knecta reads/],
    ['TOO_MANY_PAGES', /more pages than Knecta reads/],
    ['READ_TOO_SLOW', /took too long/],
    ['READER_STOPPED', /stopped before it ended/],
    ['UNSUPPORTED_TYPE', /not of a type Knecta reads/],
    ['NOT_TEXT', /not text in UTF-8/],
  ])('says why a file with %s cannot be read', (readCode, words) => {
    expect(fileState(stored({ readStatus: 'unreadable', readCode }))).toEqual({ live: false, status: 'failed', text: 'Cannot be read', reason: expect.stringMatching(words) });
  });

  it.each(['SOMETHING_NEW', 'toString', null])('has a sentence for the unknown code %s', (code) => {
    expect(fileState(stored({ readStatus: 'unreadable', readCode: code as ContextReadCode }))).toMatchObject({ reason: expect.stringMatching(/^Knecta could not read it\./) });
  });

  it.each([
    [{ pages: 10, pagesWithoutText: 3 }, '3 of 10 pages hold no text and are not used.'],
    [{ pages: 10, pagesWithoutText: 1 }, '1 of 10 pages holds no text and is not used.'],
    [{}, 'A part of it holds no text and is not used.'],
  ])('says what part of a file is not used (%o)', (facts, reason) => {
    expect(fileState(stored({ readStatus: 'partial', ...facts }))).toEqual({ live: false, status: 'partial', text: 'Read in part', reason });
  });

  it('says Read', () => {
    expect(fileState(stored({}))).toEqual({ live: false, status: 'completed', text: 'Read', reason: null });
  });

  const uploading = (upload: AddedPart['upload'], pages: number | null = null): AddedPart => ({ ...stored({ pages, readStatus: null }), upload });
  const source = new File(['x'], 'a.pdf');

  it.each<[AddedPart['upload'], number | null, string]>([
    [{ phase: 'waiting', source }, null, 'Waiting to upload'],
    [{ phase: 'sending', source, percent: 0 }, null, 'Uploading'],
    [{ phase: 'sending', source, percent: 40 }, null, 'Uploading 40%'],
    [{ phase: 'sending', source, percent: 100 }, null, 'Uploading'],
    [{ phase: 'reading', source, queued: true, pagesRead: null }, null, 'Waiting to be read'],
    [{ phase: 'reading', source, queued: false, pagesRead: null }, 214, 'Reading'],
    [{ phase: 'reading', source, queued: false, pagesRead: 12 }, 214, 'Reading page 12 of 214'],
    [{ phase: 'reading', source, queued: false, pagesRead: 0 }, 214, 'Reading page 1 of 214'],
    [{ phase: 'reading', source, queued: false, pagesRead: 215 }, 214, 'Reading page 214 of 214'],
  ])('while it is on its way says so in words (case %#)', (upload, pages, text) => {
    expect(fileState(uploading(upload, pages))).toEqual({ live: true, text });
  });

  it('a failed upload is not part of the context', () => {
    expect(fileState(uploading({ phase: 'failed', source, error: 'No connection', canRetry: true }))).toMatchObject({ text: 'Not uploaded', reason: 'No connection. It is not part of the context.' });
  });
});

describe('uploadRefusal and partName', () => {
  const sized = (name: string, size: number) => Object.defineProperty(new File(['x'], name), 'size', { value: size });
  const MB = 1024 * 1024;

  it('refuses what is not worth sending', () => {
    const limits = { maxPdfMb: 7, maxPages: 300, maxFiles: 10 };
    expect(uploadRefusal(sized('a.docx', 5))).toMatch(/^a\.docx was not added: Knecta reads \.pdf/);
    expect(uploadRefusal(sized('a.md', 0))).toBe('a.md was not added: it is empty.');
    // The most a PDF may be is the setting the API gives
    expect(uploadRefusal(sized('a.pdf', 7 * MB + 1), limits)).toBe('a.pdf was not added: it is larger than 7 MB.');
    expect(uploadRefusal(sized('A.PDF', 7 * MB), limits)).toBeNull();
    // Without it the server says what is too large
    expect(uploadRefusal(sized('a.pdf', 500 * MB))).toBeNull();
    expect(uploadRefusal(sized('a.sql', 20 * MB + 1), limits)).toBe('a.sql was not added: it is larger than 20 MB.');
    expect(uploadRefusal(sized('a.sql', 20 * MB))).toBeNull();
    expect(uploadHint(limits)).toBe('PDF up to 7 MB. Markdown, text, CSV, YAML, JSON or SQL up to 20 MB.');
    expect(uploadHint()).toBe('PDF. Markdown, text, CSV, YAML, JSON or SQL up to 20 MB.');
  });

  it('names a part by its file, its title, or says it has none', () => {
    expect(partName(stored({ title: 'Title', fileName: 'manual.pdf' }))).toBe('manual.pdf');
    expect(partName({ kind: 'file', title: '', facts: null })).toBe('File without a name');
    expect(partName({ kind: 'text', title: '', facts: null })).toBe('Another text');
  });
});
