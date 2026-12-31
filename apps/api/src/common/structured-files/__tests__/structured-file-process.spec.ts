/** The process that reads uploaded YAML and JSON documents (OSL.8). */
import { StructuredFileProcess } from '../structured-file-process';

jest.setTimeout(120_000);

describe('StructuredFileProcess', () => {
  const files = new StructuredFileProcess();
  const read = (...texts: string[]) => files.read(texts.map((t) => Buffer.from(t)));

  it('reads YAML and JSON, in the order of the files', async () => {
    await expect(read('name: Ventas\nconcepts: []\n', '{"concept_mappings": []}')).resolves.toEqual([
      { name: 'Ventas', concepts: [] },
      { concept_mappings: [] },
    ]);
  });

  it.each([['name: [unclosed'], ['a: 1\na: 2']])('refuses a file that is not YAML: %#', async (text) => {
    await expect(read(text)).rejects.toMatchObject({ code: 'document_unreadable' });
  });

  it('refuses bytes that are not UTF-8', async () => {
    await expect(files.read([Buffer.from([0xff, 0xfe, 0x00])])).rejects.toMatchObject({ code: 'document_unreadable' });
  });

  it('refuses a few lines of aliases that stand for millions of values', async () => {
    const lines = ['a0: &a0 [x, x, x, x, x, x, x, x, x, x]'];
    for (let i = 1; i < 9; i++) lines.push(`a${i}: &a${i} [${Array(10).fill(`*a${i - 1}`).join(', ')}]`);
    await expect(read(lines.join('\n'))).rejects.toMatchObject({ code: 'document_too_complex' });
  });
});
