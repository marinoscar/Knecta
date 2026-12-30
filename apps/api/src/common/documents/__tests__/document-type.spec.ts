import { DOCUMENT_EXTENSIONS, DOCUMENT_HEAD_BYTES, documentTypeOf } from '../document-type';

const bytes = (text: string) => Buffer.from(text);

describe('what an uploaded file is', () => {
  it('a PDF is told by its header, whatever its name says, also some bytes in', () => {
    for (const name of ['manual.pdf', 'manual.txt', 'manual']) {
      expect(documentTypeOf(name, bytes('%PDF-1.7\n'))).toEqual({ format: 'pdf', kind: 'file', mime: 'application/pdf' });
    }
    expect(documentTypeOf('a.pdf', bytes(`${' '.repeat(100)}%PDF-1.4`))?.format).toBe('pdf');
    expect(documentTypeOf('a.pdf', bytes(`${' '.repeat(DOCUMENT_HEAD_BYTES)}%PDF-1.4`))).toBeNull();
  });

  it('a file named .pdf that is none is refused', () => {
    expect(documentTypeOf('manual.pdf', bytes('PK\u0003\u0004'))).toBeNull();
  });

  it.each([
    ['notas.md', 'file', 'text/markdown'],
    ['notas.TXT', 'file', 'text/plain'],
    ['datos.csv', 'file', 'text/csv'],
    ['a.yaml', 'file', 'application/yaml'],
    ['a.yml', 'file', 'application/yaml'],
    ['a.json', 'file', 'application/json'],
    ['  Vistas.SQL  ', 'sql', 'application/sql'],
  ])('%s is a text type', (name, kind, mime) => {
    expect(documentTypeOf(name, bytes('select 1'))).toEqual({ format: 'text', kind, mime });
  });

  it.each(['a.docx', 'a.xlsx', 'a.exe', 'sin-extension', 'a.constructor', 'a.__proto__', '.'])('%s is not read', (name) => {
    expect(documentTypeOf(name, bytes('text'))).toBeNull();
  });

  it('names every extension in the refusal', () => {
    expect(DOCUMENT_EXTENSIONS).toEqual(['.pdf', '.md', '.txt', '.csv', '.yaml', '.yml', '.json', '.sql']);
  });
});
