import { describe, it, expect } from 'vitest';
import { CONTEXT_FILE_EXTENSIONS, readContextFile } from '../contextFiles';

const file = (name: string, content: string | Uint8Array = 'Amounts are in cents.') => new File([content], name);

describe('reading a text file into the context', () => {
  it.each(['.md', '.txt', '.csv', '.yaml', '.yml', '.json'])('reads %s, in any letter case', async (extension) => {
    expect(CONTEXT_FILE_EXTENSIONS).toContain(extension);
    expect(await readContextFile(file(`a${extension}`))).toEqual({ text: 'Amounts are in cents.' });
    expect(await readContextFile(file(`A${extension.toUpperCase()}`))).toEqual({ text: 'Amounts are in cents.' });
  });

  it('keeps accents and line breaks', async () => {
    expect(await readContextFile(file('a.md', 'Año fiscal\r\nRegión'))).toEqual({ text: 'Año fiscal\r\nRegión' });
  });

  it.each([
    ['another extension', 'logo.png', 'abc', 'logo.png was not added: only text files can be (.md, .txt, .csv, .yaml, .yml, .json).'],
    ['no extension', 'README', 'abc', 'README was not added: only text files can be (.md, .txt, .csv, .yaml, .yml, .json).'],
    ['invalid UTF-8', 'a.txt', new Uint8Array([0xff, 0xfe, 0x41]), 'a.txt was not added: it is not a text file in UTF-8. Save it as UTF-8 text, then add it again.'],
    ['a NUL character', 'a.csv', 'a\u0000b', 'a.csv was not added: it is a binary file, not text.'],
    ['nothing in it', 'a.md', '', 'a.md was not added: it is empty.'],
    ['only spaces', 'a.md', ' \n\t ', 'a.md was not added: it is empty.'],
  ])('refuses %s', async (_name, name, content, words) => {
    expect(await readContextFile(file(name, content))).toEqual({ refused: words });
  });

  it('refuses a file over 20 MB without reading it, and takes one of exactly 20 MB', async () => {
    const sized = (size: number) => Object.defineProperty(file('big.txt'), 'size', { value: size });
    expect(await readContextFile(sized(20 * 1024 * 1024 + 1))).toEqual({ refused: 'big.txt was not added: it is larger than the 20 MB one request can carry.' });
    expect(await readContextFile(sized(20 * 1024 * 1024))).toHaveProperty('text');
  });
});
