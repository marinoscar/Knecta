/**
 * Files made to exhaust the reader, or to make it do more than read (#1279,
 * #1268). Each goes through the reader process, as in the API: it answers with
 * the cells or a code, and the next file is read. A link to another workbook
 * saved by LibreOffice is in `semantic-models/excel/__tests__/people-files.spec.ts`.
 */
import * as XLSX from 'xlsx';
import { deflateRawSync } from 'zlib';
import { readWorkbook } from '../workbook-reader';
import { WorkbookProcess } from '../workbook-process';
import { MAX_META_ROWS, META_SHEET } from '../workbook.types';
import { assertUnpackedSize } from '../zip-sizes';
import { THINGS } from './example';

jest.setTimeout(120_000);

const HEADER = ['Name', 'Description', 'Kind', 'Formula', 'Used by', 'Knecta ID'];
const MB = 1024 * 1024;

type Sheets = Record<string, XLSX.WorkSheet>;

function file(sheets: Sheets, options: Partial<XLSX.WritingOptions> = {}): Buffer {
  const book: XLSX.WorkBook = { SheetNames: Object.keys(sheets), Sheets: sheets };
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx', bookSST: true, compression: true, ...options });
}
const things = (...rows: unknown[][]) => XLSX.utils.aoa_to_sheet([HEADER, ...rows]);

/** A zip archive of deflated parts; `declared` is the size its headers claim. */
function zip(entries: Array<{ name: string; data: Buffer; declared?: number }>): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const { name, data, declared = data.length } of entries) {
    const packed = deflateRawSync(data);
    const title = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(declared, 22);
    local.writeUInt16LE(title.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(declared, 24);
    central.writeUInt16LE(title.length, 28);
    central.writeUInt32LE(offset, 42);
    parts.push(local, title, packed);
    directory.push(central, title);
    offset += local.length + title.length + packed.length;
  }
  const listed = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(listed.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, listed, end]);
}

const refused = (bytes: Buffer, code = 'workbook_too_large') =>
  expect(() => readWorkbook(bytes, [THINGS])).toThrow(expect.objectContaining({ code }));

const workbooks = new WorkbookProcess();
const inProcess = (bytes: Buffer) => workbooks.read(bytes, [THINGS]);

it('refuses one long text shown in very many cells, in the reader process', async () => {
  const long = 'x'.repeat(32_000);
  const bytes = file({ Things: things(...Array.from({ length: 17_000 }, (_, i) => [`t${i}`, long])) });
  expect(bytes.length).toBeLessThan(MB);

  await expect(new WorkbookProcess().read(bytes, [THINGS])).rejects.toMatchObject({ code: 'workbook_too_large' });
});

it('reads the most rows with 500 characters each', () => {
  const rows = Array.from({ length: 20_000 }, (_, i) => [`t${i}`, 'd'.repeat(500)]);

  expect(readWorkbook(file({ Things: things(...rows) }), [THINGS]).sheets.things.rows).toHaveLength(20_000);
});

it('counts the _knecta sheet in the text limit, and limits its keys', () => {
  const meta = (rows: unknown[][]) => file({ Things: things(['a']), [META_SHEET]: XLSX.utils.aoa_to_sheet(rows) });

  refused(meta(Array.from({ length: MAX_META_ROWS + 1 }, (_, i) => [`k${i}`, 'v'])));
  expect(Object.keys(readWorkbook(meta(Array.from({ length: MAX_META_ROWS }, (_, i) => [`k${i}`, 'v'])), [THINGS]).meta)).toHaveLength(
    MAX_META_ROWS,
  );
});

describe('a zip bomb', () => {
  const zeros = Buffer.alloc(300 * MB);

  it('is refused by what its parts unpack to, in a small file', async () => {
    const bytes = zip([{ name: 'xl/worksheets/sheet1.xml', data: zeros }]);
    expect(bytes.length).toBeLessThan(MB);

    refused(bytes);
    await expect(inProcess(bytes)).rejects.toMatchObject({ code: 'workbook_too_large' });
    await expect(inProcess(file({ Things: things(['after']) }))).resolves.toMatchObject({ meta: {} });
  });

  it('is refused when it declares less than it holds, and when its parts add up', () => {
    refused(zip([{ name: 'a', data: zeros, declared: 10 }]));
    const part = zeros.subarray(0, 100 * MB);
    refused(zip(['a', 'b', 'c'].map((name) => ({ name, data: part }))));
  });

  it('is refused when it declares more than the limit, whatever it holds', () => {
    refused(zip([{ name: 'a', data: Buffer.from('a'), declared: 3_000_000_000 }]));
  });

  it('leaves alone what is under the limit, and refuses a broken archive', () => {
    expect(() => assertUnpackedSize(zip([{ name: 'a', data: zeros.subarray(0, MB) }]), 2 * MB)).not.toThrow();
    expect(() => assertUnpackedSize(file({ Things: things(['a']) }))).not.toThrow();
    refused(Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]), 'workbook_unreadable');
  });
});

it('reads a macro workbook renamed to .xlsx as cells only', async () => {
  const book: XLSX.WorkBook = { SheetNames: ['Things'], Sheets: { Things: things(['a', 'b']) } };
  book.vbaraw = Buffer.from('not really a macro project');
  const bytes = XLSX.write(book, { type: 'buffer', bookType: 'xlsm', bookVBA: true });

  await expect(inProcess(bytes)).resolves.toEqual({
    meta: {},
    sheets: { things: { missingColumns: [], rows: [{ row: 2, id: null, cells: expect.objectContaining({ name: 'a', description: 'b' }) }] } },
  });
});

it('gives the stored result of a formula, also one that names another workbook, and never works it out', async () => {
  const sheet = things(['a', 'b', 'c']);
  sheet.A2 = { t: 's', v: 'stored name', f: '"other"&"name"' };
  sheet.B2 = { t: 's', v: 'stored text', f: "'[https://example.invalid/secrets.xlsx]Sheet1'!A1" };
  sheet.C2 = { t: 'n', v: 41, f: '1+1' };

  const [row] = (await inProcess(file({ Things: sheet }))).sheets.things.rows;

  expect(row.cells).toMatchObject({ name: 'stored name', description: 'stored text', kind: '41' });
});

it('ignores a sheet named __proto__', async () => {
  // Added as a property of its own: a plain assignment would set the prototype
  const sheets: Sheets = { Things: things(['a']) };
  Object.defineProperty(sheets, '__proto__', { value: things(['evil']), enumerable: true });
  const bytes = XLSX.write({ SheetNames: ['__proto__', 'Things'], Sheets: sheets }, { type: 'buffer', bookType: 'xlsx' });

  const read = readWorkbook(bytes, [THINGS]);

  await expect(inProcess(bytes)).resolves.toEqual(read);
  expect(read.sheets.things.rows.map((row) => row.cells.name)).toEqual(['a']);
  expect(Object.keys(read.sheets)).toEqual(['things']);
  expect(({} as Record<string, unknown>).A1).toBeUndefined();
});

it('refuses a header of 1 MB with a code', async () => {
  // No writer makes such a cell: put the text into the written file
  const archive = XLSX.CFB.read(file({ Things: things(['a']) }), { type: 'buffer' });
  const strings = XLSX.CFB.find(archive, '/xl/sharedStrings.xml')!;
  const xml = Buffer.from(strings.content as Uint8Array).toString();
  strings.content = Buffer.from(xml.replace('>Name<', `>${'h'.repeat(MB)}<`));
  const bytes = XLSX.CFB.write(archive, { fileType: 'zip', type: 'buffer' }) as Buffer;

  await expect(inProcess(bytes)).rejects.toMatchObject({ code: 'workbook_too_large' });
});
