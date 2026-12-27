import * as XLSX from 'xlsx';
import { csvCell, type CsvCell } from '../../common/utils/csv';
import type { AnswerSummary } from './answers.types';
import type { AnswersExportFormat } from './dto/answers-query.dto';

/**
 * The spreadsheet of answers (ANS.3, #974; docs/specs/ANSWERS.md, "The
 * spreadsheet"): its columns and the two file formats. Pure functions.
 *
 * No comment, SQL, answer text, review note or cost has a column. A value that
 * was not recorded is an empty cell, never 0.
 */

/** Most answers in one file; `X-Answers-Truncated: true` when more match. */
export const ANSWERS_EXPORT_MAX = 10_000;
export const ANSWERS_EXPORT_PAGE_SIZE = 500;

export const ANSWERS_EXPORT_CONTENT_TYPES: Record<AnswersExportFormat, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv; charset=utf-8',
};

/** One row of the file. `ontology` is set in the file of every ontology only. */
export interface AnswerExportRow {
  answer: AnswerSummary;
  ontology?: { id: string; name: string };
}

type Column = readonly [name: string, value: (row: AnswerExportRow) => CsvCell];

const COLUMNS: readonly Column[] = [
  ['asked_at', ({ answer }) => answer.createdAt.toISOString()],
  ['asked_by', ({ answer }) => answer.userName ?? answer.userId],
  ['question', ({ answer }) => answer.question],
  ['follow_up', ({ answer }) => answer.followUp],
  ['mode', ({ answer }) => answer.mode],
  ['outcome', ({ answer }) => answer.outcome],
  ['rating', ({ answer }) => answer.rating],
  ['reason', ({ answer }) => answer.reason],
  ['review_requested', ({ answer }) => answer.reviewRequested],
  ['verified', ({ answer }) => answer.verified],
  ['provider', ({ answer }) => answer.provider],
  ['model', ({ answer }) => answer.model],
  ['tokens_prompt', ({ answer }) => answer.tokens?.prompt],
  ['tokens_completion', ({ answer }) => answer.tokens?.completion],
  ['tokens_total', ({ answer }) => answer.tokens?.total],
  ['duration_seconds', ({ answer }) => (answer.durationMs === null ? null : answer.durationMs / 1000)],
  ['model_calls', ({ answer }) => answer.llmCalls],
  ['signals', ({ answer }) => answer.signals.join('; ')],
  ['chat_id', ({ answer }) => answer.chatId],
  ['message_id', ({ answer }) => answer.messageId],
];

const ONTOLOGY_COLUMNS: readonly Column[] = [
  ['ontology_id', ({ ontology }) => ontology?.id],
  ['ontology', ({ ontology }) => ontology?.name],
];

/** The header row, then one row per answer. */
export function answersTable(rows: readonly AnswerExportRow[], withOntology: boolean): CsvCell[][] {
  const columns = withOntology ? [...COLUMNS, ...ONTOLOGY_COLUMNS] : COLUMNS;
  return [columns.map(([name]) => name), ...rows.map((row) => columns.map(([, value]) => value(row)))];
}

/** RFC 4180 with CRLF line ends, and a byte order mark so that Excel reads the accents. */
function toCsv(table: CsvCell[][]): Buffer {
  return Buffer.from(`\uFEFF${table.map((cells) => cells.map(csvCell).join(',') + '\r\n').join('')}`, 'utf8');
}

/** Excel holds at most this many UTF-16 units per cell; the `xlsx` package throws above it. */
const XLSX_CELL_MAX = 32_767;
const XLSX_CUT_NOTE = '… [cut: too long for an Excel cell, the CSV file has the whole text]';

/** A text cell Excel can open: cut with a note when it is too long, without the two characters XML refuses. */
function xlsxText(text: string): string {
  const clean = text.replace(/[\uFFFE\uFFFF]/g, '\uFFFD');
  if (clean.length <= XLSX_CELL_MAX) return clean;
  // Never half of a surrogate pair
  return clean.slice(0, XLSX_CELL_MAX - XLSX_CUT_NOTE.length).replace(/[\uD800-\uDBFF]$/, '') + XLSX_CUT_NOTE;
}

/** Text is written as string cells (`t: 's'`), so nothing in the file is a formula. */
function toXlsx(table: CsvCell[][], sheet: string): Buffer {
  const cells = table.map((row) => row.map((value) => (typeof value === 'string' ? xlsxText(value) || null : value)));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(cells), sheet);
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx', bookSST: true, compression: true });
}

/** The data gaps of an ontology (#1234) are written with it too. */
export function writeAnswersFile(format: AnswersExportFormat, table: CsvCell[][], sheet = 'Answers'): Buffer {
  return format === 'csv' ? toCsv(table) : toXlsx(table, sheet);
}
