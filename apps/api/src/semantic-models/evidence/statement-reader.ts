/**
 * Which connection a statement of a SQL file is about (#1347): the file does
 * not say. The statement is read in the dialect of each connection, against
 * its tables, and belongs to the one whose tables it names. One that names
 * tables of several connections is read against all of them. No I/O.
 */
import type { SqlDialect } from '../../common/sql/sql-analysis';
import { splitStatements } from '../../common/sql/sql-text';
import { claimsOfStatement, type EvidenceStatement, type StatementClaims } from './aggregate';
import { compileVocabulary, type EvidenceVocabulary, type EvidenceVocabularyInput } from './vocabulary';

/** The tables of one connection of the run, and how its SQL is read. */
export interface SourceTables {
  dialect: SqlDialect;
  tables: EvidenceVocabularyInput['tables'];
}

export interface FileReader {
  /** The statements of a file, in the dialect that splits it, read a piece at a time so that other work goes on. */
  split(text: string, signal?: AbortSignal): Promise<Array<Pick<EvidenceStatement, 'text' | 'dialect'>>>;
  /** For `collectClaims`. */
  read(statement: Pick<EvidenceStatement, 'text' | 'dialect'>): StatementClaims;
  vocabulary: EvidenceVocabulary;
}

/** Characters split in one go, and the most a piece grows to before what cannot be read is passed over. */
const PIECE = 100_000;
const MAX_PIECE = 1_600_000;
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Where a piece that may reach `end` stops: after the last semicolon that ends a line, else after the last one. */
function cutBefore(text: string, start: number, end: number): number {
  if (end >= text.length) return text.length;
  const line = text.lastIndexOf(';\n', end) + 1;
  return line > start ? line : text.lastIndexOf(';', end) + 1;
}

/**
 * `splitStatements` of a long file, a piece at a time. A piece ends at a
 * semicolon; when that one stands inside a string or a comment the piece cannot
 * be read, and is taken again twice as long, up to `MAX_PIECE`. What cannot be
 * read by then (a quote that is never closed) stays one statement, and the
 * reading goes on behind it: no file holds up other work for long.
 */
async function splitFile(text: string, dialect: SqlDialect, signal?: AbortSignal): Promise<{ statements: string[]; readable: boolean }> {
  const statements: string[] = [];
  let readable = true;
  let start = 0;
  let size = PIECE;
  while (start < text.length) {
    signal?.throwIfAborted();
    const cut = cutBefore(text, start, start + size);
    // One statement longer than the piece
    if (cut <= start) {
      size *= 2;
      continue;
    }
    const piece = splitStatements(text.slice(start, cut), dialect);
    if (!piece.readable && cut < text.length && size < MAX_PIECE) {
      size *= 2;
    } else {
      for (const s of piece.statements) statements.push(s);
      readable &&= piece.readable;
      start = cut;
      size = PIECE;
    }
    await nextTurn();
  }
  return { statements, readable };
}

const tablesNamed = (result: StatementClaims): number => (result.parsed ? result.claims.filter((c) => c.kind === 'table_use').length : 0);

/** The reading that names most tables, when one does; the first of several that name as many. */
function best(readings: StatementClaims[]): { result: StatementClaims; tie: boolean } {
  const most = Math.max(...readings.map(tablesNamed));
  const first = readings.filter((r) => tablesNamed(r) === most);
  if (most > 0) return { result: first[0], tie: first.length > 1 };
  // Nothing is known: a statement that some dialect could read says more than one that none could
  return { result: readings.find((r) => !r.parsed && r.reason === 'no_known_table') ?? readings[0], tie: false };
}

export function createFileReader(sources: readonly SourceTables[], settings: Omit<EvidenceVocabularyInput, 'tables'>): FileReader {
  const all = compileVocabulary({ ...settings, tables: sources.flatMap((s) => s.tables) });
  // Of one connection they are the same tables, and compiling thousands twice takes long
  const each = sources.map((s) => ({ dialect: s.dialect, vocabulary: sources.length === 1 ? all : compileVocabulary({ ...settings, tables: s.tables }) }));
  const dialects = [...new Set(sources.map((s) => s.dialect))];
  return {
    vocabulary: all,
    split: async (text, signal) => {
      let chosen: { dialect: SqlDialect; statements: string[] } | null = null;
      for (const dialect of dialects) {
        const { statements, readable } = await splitFile(text, dialect, signal);
        if (readable || !chosen) chosen = { dialect, statements };
        if (readable) break;
      }
      const { dialect, statements } = chosen!;
      return statements.map((statement) => ({ text: statement, dialect }));
    },
    read: ({ text, dialect }) => {
      if (each.length === 1) return claimsOfStatement({ text, dialect }, all);
      const own = best(each.map((s) => claimsOfStatement({ text, dialect: s.dialect }, s.vocabulary)));
      const together = best(dialects.map((d) => claimsOfStatement({ text, dialect: d }, all))).result;
      // Several connections have tables of these names, and nothing says which is meant: read against all, such a name is no table
      if (own.tie) return together;
      return tablesNamed(together) > tablesNamed(own.result) ? together : own.result;
    },
  };
}
