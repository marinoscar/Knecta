import * as XLSX from 'xlsx';
import { CELL_MAX, CUT_MARK, cutText, readCellText, textForCell } from '../cell-text';
import { readWorkbook } from '../workbook-reader';
import { writeWorkbook } from '../workbook-writer';
import { MAX_ROWS, MAX_TOTAL_ROWS, WorkbookError, type SheetSpec, type WorkbookInput } from '../workbook.types';
import { exampleInput, PARTS, THINGS } from './example';

const SPECS = [THINGS, PARTS];

/** A workbook built by hand, as a person might leave it. */
function handMade(sheets: Record<string, unknown[][]>): Buffer {
  const book = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

const codeOf = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return error instanceof WorkbookError ? error.code : error;
  }
  return 'no error';
};

describe('write then read', () => {
  it('gives the same rows and meta, without information columns', async () => {
    const input = exampleInput();
    const read = readWorkbook(await writeWorkbook(input), SPECS);

    expect(read.meta).toEqual({ format: input.format, ...input.meta });
    expect(Object.keys(read.sheets)).toEqual(['things', 'parts']);
    for (const { spec, rows } of input.sheets) {
      const sheet = read.sheets[spec.key];
      expect(sheet.missingColumns).toEqual([]);
      expect(sheet.rows).toEqual(
        rows.map((row, index) => ({
          row: 6 + index,
          id: row.id,
          cells: Object.fromEntries(
            spec.columns.filter((column) => column.kind !== 'information').map((column) => [column.key, row.cells[column.key]]),
          ),
        })),
      );
    }
  });

  it('cuts a text longer than a cell, at a whole character, with the mark', async () => {
    const long = 'a'.repeat(40_000);
    // The cut would fall inside the emoji
    const pairs = `${'a'.repeat(CELL_MAX - CUT_MARK.length - 1)}🚀${'b'.repeat(100)}`;
    const input = exampleInput();
    input.sheets[0].rows = [{ id: null, cells: { name: 'long', description: long, formula: pairs } }];

    const [row] = readWorkbook(await writeWorkbook(input), SPECS).sheets.things.rows;

    expect(row.cells.description).toBe(long.slice(0, CELL_MAX - CUT_MARK.length) + CUT_MARK);
    expect(row.cells.description).toHaveLength(CELL_MAX);
    expect(row.cells.formula).toBe('a'.repeat(CELL_MAX - CUT_MARK.length - 1) + CUT_MARK);
  });

  it('drops the characters XML cannot hold, and reads blanks as nothing', async () => {
    const input = exampleInput();
    input.sheets[0].rows = [{ id: null, cells: { name: 'a\u0000b\u000Bc\uFFFF\uD800d', description: '   ', formula: 'x\r\ny  \n' } }];

    const [row] = readWorkbook(await writeWorkbook(input), SPECS).sheets.things.rows;

    expect(row.cells).toEqual({ name: 'abcd', description: null, kind: null, formula: 'x\ny' });
  });

  it('writes one empty row for a sheet without rows, and reads none', async () => {
    const input = exampleInput();
    input.sheets.forEach((sheet) => (sheet.rows = []));
    input.lists.Kinds = [];

    const read = readWorkbook(await writeWorkbook(input), SPECS);

    expect(read.sheets).toEqual({ things: { missingColumns: [], rows: [] }, parts: { missingColumns: [], rows: [] } });
  });

  it('refuses to write more rows than it would read', async () => {
    const rows = (count: number) => Array.from({ length: count }, () => ({ id: null, cells: {} }));
    const input = exampleInput();
    input.sheets[0].rows = rows(MAX_ROWS + 1);
    await expect(writeWorkbook(input)).rejects.toMatchObject({ code: 'workbook_too_large' });

    const sheet: WorkbookInput['sheets'][number] = input.sheets[0];
    input.sheets = Array.from({ length: MAX_TOTAL_ROWS / MAX_ROWS + 1 }, () => ({ ...sheet, rows: rows(MAX_ROWS) }));
    await expect(writeWorkbook(input)).rejects.toMatchObject({ code: 'workbook_too_large' });
  });
});

describe('the reader, on a file a person changed', () => {
  it('finds moved, added and differently cased columns, without title rows', () => {
    const bytes = handMade({
      Things: [
        ['My notes', ' DESCRIPTION ', 'knecta id', 'name', 'used by', 'Check'],
        ['keep', 'first one', 't:1', 'first', 'x', 'OK'],
        ['only a note', null, 't:gone', '   ', null, 'Name is missing'],
        [],
        [null, 12, null, true, null, null],
      ],
    });

    expect(readWorkbook(bytes, SPECS)).toEqual({
      meta: {},
      sheets: {
        things: {
          missingColumns: [],
          rows: [
            // Kind and Formula are not in the file, so they have no key: nothing was emptied
            { row: 2, id: 't:1', cells: { name: 'first', description: 'first one' } },
            { row: 5, id: null, cells: { name: 'TRUE', description: '12' } },
          ],
        },
      },
    });
  });

  it('finds the header on any of the first ten rows', () => {
    const above = (rows: number) => handMade({ Things: [...Array.from({ length: rows }, () => ['title']), ['Name'], ['a']] });

    expect(readWorkbook(above(9), SPECS).sheets.things.rows).toEqual([{ row: 11, id: null, cells: { name: 'a' } }]);
    expect(readWorkbook(above(10), SPECS).sheets.things).toEqual({ missingColumns: ['Name'], rows: [] });
  });

  it('names the required columns that are missing', () => {
    const bytes = handMade({ 'Parts of things': [['title'], ['Thing', 'Something else'], ['a', 'b']] });

    expect(readWorkbook(bytes, SPECS).sheets).toEqual({ parts: { missingColumns: ['Part'], rows: [] } });
  });

  it('reads dates and numbers as the text a person sees', () => {
    const sheet = XLSX.utils.aoa_to_sheet([['Name', 'Description'], ['n', 123456789012345]]);
    sheet.A3 = { t: 'n', v: 46384, z: 'yyyy-mm-dd' };
    sheet.B3 = { t: 'n', v: 0.25, z: '0%' };
    sheet['!ref'] = 'A1:B3';
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Things');

    const { rows } = readWorkbook(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), SPECS).sheets.things;

    expect(rows.map((row) => row.cells)).toEqual([
      { name: 'n', description: '123456789012345' },
      { name: '2026-12-28', description: '25%' },
    ]);
  });

  it('turns the line breaks of Excel into \\n', () => {
    const bytes = handMade({ Things: [['Name'], ['a\r\nb\rc_x000D_d   ']] });

    expect(readWorkbook(bytes, SPECS).sheets.things.rows[0].cells.name).toBe('a\nb\nc\nd');
  });

  it('counts rows with text, however far formatting reaches, and refuses one too many', () => {
    const body = (count: number) => [['Name'], ...Array.from({ length: count }, (_, index) => [`n${index}`])];
    const spec: SheetSpec[] = [THINGS];

    expect(readWorkbook(handMade({ Things: body(MAX_ROWS) }), spec).sheets.things.rows).toHaveLength(MAX_ROWS);
    expect(codeOf(() => readWorkbook(handMade({ Things: body(MAX_ROWS + 1) }), spec))).toBe('workbook_too_large');
    // A row far below, after a gap, is not lost
    const far = XLSX.utils.aoa_to_sheet([['Name'], ['a']]);
    XLSX.utils.sheet_add_aoa(far, [['far below']], { origin: 'A50000' });
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, far, 'Things');
    const { rows } = readWorkbook(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), spec).sheets.things;
    expect(rows.map((row) => row.row)).toEqual([2, 50_000]);
  });

  it('refuses what is no workbook, and a file over 10 MB', () => {
    expect(codeOf(() => readWorkbook(Buffer.from('Name,Description\na,b\n'), SPECS))).toBe('workbook_unreadable');
    expect(codeOf(() => readWorkbook(Buffer.from('PK\u0003\u0004 broken'), SPECS))).toBe('workbook_unreadable');
    expect(codeOf(() => readWorkbook(Buffer.alloc(10 * 1024 * 1024 + 1), SPECS))).toBe('workbook_too_large');
  });
});

describe('cell text', () => {
  it('leaves a text that fits, and gives what the reader will give back', () => {
    expect(cutText('a'.repeat(CELL_MAX))).toHaveLength(CELL_MAX);
    expect(readCellText(textForCell('a\r\nb '))).toBe('a\nb');
    expect(readCellText(' \n ')).toBeNull();
  });
});
