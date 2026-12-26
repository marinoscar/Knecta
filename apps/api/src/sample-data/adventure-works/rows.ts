/**
 * The rows of a source file (#1007), as `examples/adventure-works/lib/build-sql.mjs`
 * reads them. An error names the file, the record and the column, never a value.
 */
import type { SampleColumn, SampleTable } from './tables';

/** A file that is not the one the sample was made with, although its checksum may be right. */
export class SampleRowsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SampleRowsError';
  }
}

export function decode(table: SampleTable, bytes: Uint8Array): string {
  return new TextDecoder(table.utf16 ? 'utf-16le' : 'utf-8', { fatal: true }).decode(bytes);
}

/**
 * The records of a file. A field ends at a tab and the last field of a record at
 * the end of its line, so a line break inside a `multiline` column is part of the
 * value. Anywhere else it means a record with too few fields.
 */
export function* records(table: SampleTable, text: string): Generator<string[]> {
  const { columns } = table;
  const last = columns.length - 1;
  let at = 0;
  for (let number = 1; at < text.length; number++) {
    const fail = (why: string): never => {
      throw new SampleRowsError(`${table.file}, record ${number}: ${why}`);
    };
    const record: string[] = [];
    for (let i = 0; i < last; i++) {
      const tab = text.indexOf('\t', at);
      if (tab === -1) fail(`${i + 1} fields, expected ${columns.length}`);
      const value = text.slice(at, tab);
      if (value.includes('\n') && !columns[i].multiline) fail(`the line ends inside ${columns[i].name}`);
      record.push(value);
      at = tab + 1;
    }
    const newline = text.indexOf('\n', at);
    const end = newline === -1 ? text.length : newline;
    const value = text.slice(at, end).replace(/\r$/, '');
    if (value.includes('\t')) fail(`more than ${columns.length} fields`);
    record.push(value);
    at = end + 1;
    yield record;
  }
}

const SHAPES: Record<string, RegExp> = {
  integer: /^-?\d+$/,
  numeric: /^-?(\d+(\.\d*)?|\.\d+)$/,
  date: /^(\d{4}-\d{2}-\d{2}) \d{2}:\d{2}:\d{2}(\.\d+)?$/,
  boolean: /^[01]$/,
  uuid: /^\{?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\}?$/i,
};

/** One value as PostgreSQL reads it from text. An empty one is NULL. */
export function valueOf(column: SampleColumn, value: string): string | null {
  if (value === '') return null;
  const kind = column.uuid ? 'uuid' : column.type!.replace(/\(.*/, '');
  const match = SHAPES[kind]?.exec(value);
  if (SHAPES[kind] && !match) throw new SampleRowsError(`a value of ${column.name} is not of type ${kind}`);
  if (kind === 'date') return match![1];
  if (kind === 'uuid') return match![1].toLowerCase();
  if (kind === 'boolean') return value === '1' ? 't' : 'f';
  return kind === 'text' && column.trim ? value.trimEnd() : value;
}

export const loadedColumns = (table: SampleTable) => table.columns.filter((c) => !c.skip) as (SampleColumn & { type: string })[];

/**
 * The rows in batches, each as one array of values per loaded column. Throws
 * `SampleRowsError` when a value has another shape, or, after the last batch,
 * when the number of rows is not the known one.
 */
export function* batches(table: SampleTable, text: string, size = 5000): Generator<(string | null)[][]> {
  const empty = () => loadedColumns(table).map((): (string | null)[] => []);
  let batch = empty();
  let rows = 0;
  for (const record of records(table, text)) {
    let at = 0;
    table.columns.forEach((column, i) => {
      if (!column.skip) batch[at++].push(valueOf(column, record[i]));
    });
    if (++rows % size === 0) {
      yield batch;
      batch = empty();
    }
  }
  if (rows % size > 0) yield batch;
  if (rows !== table.rows) throw new SampleRowsError(`${table.file} has ${rows} rows, expected ${table.rows}`);
}
