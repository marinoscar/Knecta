/** Reading and editing a workbook in the integration tests of the Excel routes. */
import * as XLSX from 'xlsx';

export const binary = (res: any, done: (error: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

/** The header row of every sheet of the workbook. */
const HEADER = 4;

/** Changes the cells of an exported workbook, by sheet and column header. */
export class Book {
  private readonly book: XLSX.WorkBook;
  constructor(bytes: Buffer) {
    this.book = XLSX.read(bytes, { type: 'buffer', cellStyles: true });
  }
  private cellOf(sheet: string, column: string, row: number): string {
    const headers = XLSX.utils.sheet_to_json<string[]>(this.book.Sheets[sheet], { header: 1, range: HEADER, blankrows: true })[0];
    const c = headers.indexOf(column);
    if (c < 0) throw new Error(`No column ${column} in ${sheet}`);
    return XLSX.utils.encode_cell({ r: row, c });
  }
  /** The first row whose `column` holds `value`. */
  find(sheet: string, column: string, value: string): number {
    for (let row = HEADER + 1; row < 20_000; row++) {
      if (this.book.Sheets[sheet][this.cellOf(sheet, column, row)]?.v === value) return row;
    }
    throw new Error(`No ${value} in ${sheet}.${column}`);
  }
  set(sheet: string, row: number, column: string, value: string): this {
    this.book.Sheets[sheet][this.cellOf(sheet, column, row)] = { t: 's', v: value };
    return this;
  }
  /** Puts a formula with a stored result in a cell. */
  formula(sheet: string, row: number, column: string, formula: string, result: string): this {
    this.book.Sheets[sheet][this.cellOf(sheet, column, row)] = { t: 's', v: result, f: formula };
    return this;
  }
  /** Takes a whole column out of a sheet, its header too. */
  drop(sheet: string, column: string): this {
    const { c } = XLSX.utils.decode_cell(this.cellOf(sheet, column, HEADER));
    for (const address of Object.keys(this.book.Sheets[sheet])) {
      if (!address.startsWith('!') && XLSX.utils.decode_cell(address).c === c) delete this.book.Sheets[sheet][address];
    }
    return this;
  }
  edit(sheet: string, key: string, name: string, column: string, value: string): this {
    return this.set(sheet, this.find(sheet, key, name), column, value);
  }
  /** Empties a row, its Knecta ID too: the row is gone. */
  remove(sheet: string, key: string, name: string): this {
    const row = this.find(sheet, key, name);
    for (const address of Object.keys(this.book.Sheets[sheet])) {
      if (!address.startsWith('!') && XLSX.utils.decode_cell(address).r === row) delete this.book.Sheets[sheet][address];
    }
    return this;
  }
  /** Empties every row of the sheets, as a person who replaces the example rows of a template. */
  clear(...sheets: string[]): this {
    for (const sheet of sheets) {
      for (const address of Object.keys(this.book.Sheets[sheet])) {
        if (!address.startsWith('!') && XLSX.utils.decode_cell(address).r > HEADER) delete this.book.Sheets[sheet][address];
      }
    }
    return this;
  }
  /** Adds rows after the last one that has a value in `column`. */
  append(sheet: string, column: string, rows: Record<string, string>[]): this {
    const target = this.book.Sheets[sheet];
    let at = HEADER + 1;
    while (target[this.cellOf(sheet, column, at)]?.v) at++;
    for (const cells of rows) {
      for (const [header, value] of Object.entries(cells)) this.set(sheet, at, header, value);
      at++;
    }
    const range = XLSX.utils.decode_range(target['!ref']!);
    range.e.r = Math.max(range.e.r, at - 1);
    target['!ref'] = XLSX.utils.encode_range(range);
    return this;
  }
  bytes(): Buffer {
    return XLSX.write(this.book, { type: 'buffer', bookType: 'xlsx', compression: true }) as Buffer;
  }
}
