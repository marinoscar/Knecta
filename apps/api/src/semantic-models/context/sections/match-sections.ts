/**
 * Which tables a section is about (SCE.4, #1338;
 * docs/specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md, "Matching sections to tables").
 * Pure: no database and no model call, so the same text and the same tables
 * always give the same answer.
 *
 * A table is found by its name as a whole word, without case, alone, with its
 * schema before it or with one of its columns after it. The names are in an
 * index by their first word and a text is read once, whatever the number of
 * tables: 5,000 sections against 2,000 tables take well under a second.
 */
import type { ContextPartKind } from '../context-parts';
import { COMMON_WORDS } from './common-words';

export interface VocabularyColumn {
  name: string;
  /** What else it is called: the name and label of its field. */
  aliases?: readonly string[];
}

export interface VocabularyTable {
  /** Null when it cannot be told which source the table belongs to. */
  sourceKey: string | null;
  database: string | null;
  schema: string;
  table: string;
  columns: readonly VocabularyColumn[];
  /** What else it is called: the names and labels of its datasets. */
  aliases?: readonly string[];
  /** It is in the schema of a table of the run, and nobody chose it (#1339). */
  notInRun?: boolean;
}

/** The tables a section can be about. */
export type SectionVocabulary = readonly VocabularyTable[];

export interface MatchableSection {
  heading: string | null;
  text: string;
  /** Of its part. What a person typed is general, whatever it names. */
  kind?: ContextPartKind;
}

/** One table, or one of its columns, that a section names. */
export interface SectionTarget {
  sourceKey: string | null;
  schema: string;
  table: string;
  column?: string;
  /** How often the section names it. */
  matches: number;
}

export interface SectionMatch {
  scope: 'general' | 'targeted';
  /** In the order of the vocabulary, a table before its columns; empty when general. */
  targets: SectionTarget[];
  /** The section names tables, and none of them is in the run; it then has no target. */
  notInRun?: true;
}

/** A section that names more of the tables than this is about no table in particular. */
export const GENERAL_SHARE = 0.4;
/** A shorter name counts only with a schema or a column beside it. */
export const MIN_NAME_CHARS = 4;
/** No name in quotes is longer. */
const MAX_QUOTED_CHARS = 200;

const CLOSING: Readonly<Record<string, string>> = { '"': '"', '`': '`', '[': ']' };
const OPENING: Readonly<Record<string, string>> = { '"': '"', '`': '`', ']': '[' };

let wordCharacters: Uint8Array | null = null;

/** Letters, digits, accents, `_` and `$`, by character code. */
function words(): Uint8Array {
  if (!wordCharacters) {
    wordCharacters = new Uint8Array(65_536);
    const word = /[\p{L}\p{N}\p{M}_$]/u;
    for (let code = 0; code < wordCharacters.length; code++) if (word.test(String.fromCharCode(code))) wordCharacters[code] = 1;
  }
  return wordCharacters;
}

/** The first two characters of the word from `at` to `end`, as one number; two words can share one. */
const startOf = (text: string, at: number, end: number) => (text.charCodeAt(at) * 31 + (at + 1 < end ? text.charCodeAt(at + 1) : 0)) & 0xffff;

const lower = (text: string) => text.toLowerCase();
/** A name as it is compared. */
export const plain = (name: string) => lower(name).replace(/\s+/g, ' ').trim();
/** Whether a name (`plain`) counts without a schema or a column beside it. */
export const countsAlone = (name: string) => name.length >= MIN_NAME_CHARS && !COMMON_WORDS.has(name);
/** Markdown writes `ORDER\_LINES`. */
export const withoutEscapes = (text: string) => (text.includes('\\_') ? text.replaceAll('\\_', '_') : text);

/** Written as no word of a sentence is: `order_lines`, `T001`, `OrderLines`, `ORDERS`. */
const isIdentifier = (written: string) => /[_$\d]|\p{Ll}\p{Lu}/u.test(written) || (written !== lower(written) && written === written.toUpperCase());
/** From the start of its line: marks of a list, a heading or a cell only. */
const LINE_STARTS = /(?:^|[\r\n])[\s|#*>+•\-–—\d.)]*$/;
const AFTER_TABLE = /(?<![\p{L}\p{N}_])(?:table|view|tabla|vista)[ \t]+$/iu;
const BEFORE_TABLE = /^[ \t]+(?:table|view)(?![\p{L}\p{N}_])/iu;
/** The name ends there: the end of a cell or a line, or a description of it begins. */
const NAME_ENDS = /^[ \t*]*(?:[|:;=(\t]|,(?=\S)|[-–—][ \t]|[\r\n]|$)/;
/** Characters looked at before and after a name. */
const AROUND_NAME = 40;

/**
 * Whether the text means the table and not the word: `customers` in a sentence
 * can be either. Asked only for a table that is not in the run, where a wrong
 * yes would leave out what every call should read.
 */
function namesTheTable(text: string, start: number, end: number): boolean {
  if (isIdentifier(text.slice(start, end))) return true;
  if (text[start - 1] in OPENING && text[end] === CLOSING[text[start - 1]]) return true;
  const from = Math.max(0, start - AROUND_NAME);
  const before = text.slice(from, start);
  // A cut line has no start
  const line = from === 0 || /[\r\n]/.test(before) ? before : `x${before}`;
  const after = text.slice(end, end + AROUND_NAME);
  return AFTER_TABLE.test(before) || BEFORE_TABLE.test(after) || (LINE_STARTS.test(line) && NAME_ENDS.test(after));
}

interface IndexedName {
  /** What stands after its first word. */
  rest: string;
  /** Long enough, and no common word: it counts alone. */
  alone: boolean;
  /** The tables that have this name, by place in the vocabulary. */
  tables: Set<number>;
  /** Those whose own name it is, by schema. */
  bySchema: Map<string, number[]>;
}

/** What one section names of one table. */
interface Found {
  matches: number;
  columns: Map<string, number>;
  /** For a table that is not in the run: the name can mean nothing but the table. */
  certain: boolean;
}

/** A name in the text: a word, or what stands in quotes. */
interface Segment {
  name: string;
  start: number;
  end: number;
}

class SectionMatcher {
  private readonly isWord = words();
  /** By the first word; the longest name first. */
  private readonly names = new Map<string, IndexedName[]>();
  /** By table: the column a name means. */
  private readonly columns: Map<string, string>[];
  private longestWord = 0;
  /** The first two characters a name can have: most words of a text are then not looked up. */
  private readonly starts = new Uint8Array(65_536);

  constructor(
    private readonly tables: SectionVocabulary,
    private readonly generalShare: number = GENERAL_SHARE,
  ) {
    this.columns = tables.map(({ columns }) => {
      const byName = new Map<string, string>();
      for (const { name } of columns) byName.set(plain(name), name);
      // A column is meant before a field that has its name
      for (const { name, aliases = [] } of columns) for (const alias of aliases) if (!byName.has(plain(alias))) byName.set(plain(alias), name);
      return byName;
    });
    tables.forEach(({ table, schema, aliases = [] }, at) => {
      const own = this.add(table, at);
      if (own) own.bySchema.set(lower(schema), [...(own.bySchema.get(lower(schema)) ?? []), at]);
      for (const alias of aliases) this.add(alias, at);
    });
    for (const names of this.names.values()) names.sort((a, b) => b.rest.length - a.rest.length);
  }

  private add(name: string, table: number): IndexedName | null {
    const text = plain(name);
    let from = 0;
    while (from < text.length && !this.isWord[text.charCodeAt(from)]) from++;
    const to = this.wordEnd(text, from);
    if (to === from) return null;
    const first = text.slice(from, to);
    const rest = text.slice(to);
    const names = this.names.get(first) ?? [];
    let entry = names.find((n) => n.rest === rest);
    if (!entry) {
      entry = { rest, alone: countsAlone(text), tables: new Set(), bySchema: new Map() };
      this.names.set(first, [...names, entry]);
      this.starts[startOf(first, 0, first.length)] = 1;
      this.longestWord = Math.max(this.longestWord, first.length);
    }
    entry.tables.add(table);
    return entry;
  }

  match(section: MatchableSection): SectionMatch {
    if (section.kind === 'text' || this.tables.length === 0) return { scope: 'general', targets: [] };
    const found = this.find(section);
    const inRun = [...found].filter(([table]) => !this.tables[table].notInRun);
    if (inRun.length === 0) return { scope: 'general', targets: [], ...([...found.values()].some((what) => what.certain) ? { notInRun: true as const } : {}) };
    const tooMany = found.size > 1 && found.size > this.tables.length * this.generalShare;
    if (tooMany) return { scope: 'general', targets: [] };
    return { scope: 'targeted', targets: inRun.sort(([a], [b]) => a - b).flatMap(([table, what]) => this.targetsOf(table, what)) };
  }

  /** The tables a section names, by place in the vocabulary, however many they are. */
  find({ heading, text }: MatchableSection): Map<number, Found> {
    const found = new Map<number, Found>();
    this.read(text, found, false);
    if (heading) {
      // The heading is mostly in the text already: it only adds the tables that the text does not name
      const above = new Map<number, Found>();
      this.read(heading, above, true);
      for (const [table, what] of above) {
        const inText = found.get(table);
        if (inText) inText.certain ||= what.certain;
        else found.set(table, what);
      }
    }
    return found;
  }

  private targetsOf(at: number, { matches, columns }: Found): SectionTarget[] {
    const { sourceKey, schema, table } = this.tables[at];
    const name = { sourceKey, schema, table };
    return [
      ...(matches > 0 ? [{ ...name, matches }] : []),
      ...[...columns].sort(([a], [b]) => (a < b ? -1 : 1)).map(([column, count]) => ({ ...name, column, matches: count })),
    ];
  }

  private read(source: string, found: Map<number, Found>, isHeading: boolean): void {
    const text = withoutEscapes(source);
    // Once for the whole text; a few letters are longer in lower case, and then each word is lowered
    const all = lower(text);
    const lowered = all.length === text.length ? all : null;
    for (let i = 0; i < text.length; ) {
      if (!this.isWord[text.charCodeAt(i)]) {
        i++;
        continue;
      }
      const end = this.wordEnd(text, i);
      const canBeName = end - i <= this.longestWord && (!lowered || this.starts[startOf(lowered, i, end)]);
      const names = canBeName ? this.names.get(lowered ? lowered.slice(i, end) : lower(text.slice(i, end))) : undefined;
      i = (names && this.nameAt(text, i, end, names, found, isHeading)) || end;
    }
  }

  /** Records the longest of `names` that stands here, and gives the place after it and its column; 0 when none counts. */
  private nameAt(text: string, start: number, wordEnd: number, names: readonly IndexedName[], found: Map<number, Found>, isHeading: boolean): number {
    for (const name of names) {
      const end = this.endOf(text, wordEnd, name.rest);
      if (end < 0) continue;
      const qualified = this.qualified(text, start, name);
      const tables = qualified ?? [...name.tables];
      const after = this.segmentAfter(text, end);
      const column = after && plain(after.name);
      const withColumn = column ? tables.filter((t) => this.columns[t].has(column)) : [];
      if (withColumn.length > 0) {
        for (const t of withColumn) {
          const { columns } = this.foundOf(found, t);
          const own = this.columns[t].get(column!)!;
          columns.set(own, (columns.get(own) ?? 0) + 1);
        }
        return after!.end;
      }
      if (!qualified && !name.alone) continue;
      let certain: boolean | undefined = isHeading || !!qualified || !!after || undefined;
      for (const t of tables) {
        const what = this.foundOf(found, t);
        what.matches++;
        if (this.tables[t].notInRun && !what.certain) what.certain = certain ??= namesTheTable(text, start, end);
      }
      return end;
    }
    return 0;
  }

  private foundOf(found: Map<number, Found>, table: number): Found {
    let what = found.get(table);
    if (!what) found.set(table, (what = { matches: 0, columns: new Map(), certain: false }));
    return what;
  }

  /**
   * The tables that the schema before the name leaves, and the database before
   * that; null without a schema of one of them. A word before the name that is no schema says nothing.
   */
  private qualified(text: string, start: number, name: IndexedName): number[] | null {
    const schema = this.segmentBefore(text, start);
    const tables = schema && name.bySchema.get(lower(schema.name));
    if (!tables) return null;
    const database = this.segmentBefore(text, schema.start);
    const inDatabase = database ? tables.filter((t) => lower(this.tables[t].database ?? '') === lower(database.name)) : [];
    return inDatabase.length > 0 ? inDatabase : tables;
  }

  private wordEnd(text: string, start: number): number {
    let end = start;
    while (end < text.length && this.isWord[text.charCodeAt(end)]) end++;
    return end;
  }

  /** Where a name ends whose first word ends at `at`, or -1 when the text goes on in another way. A space of the name is any white space. */
  private endOf(text: string, at: number, rest: string): number {
    if (rest === '') return at;
    let i = at;
    for (const c of rest) {
      if (c === ' ') {
        const before = i;
        while (i < text.length && /\s/.test(text[i])) i++;
        if (i === before) return -1;
      } else {
        const part = text.slice(i, i + c.length);
        if (part !== c && lower(part) !== c) return -1;
        i += c.length;
      }
    }
    const goesOn = this.isWord[text.charCodeAt(i - 1)] && i < text.length && this.isWord[text.charCodeAt(i)];
    return goesOn ? -1 : i;
  }

  /** The name before the dot before `start`. */
  private segmentBefore(text: string, start: number): Segment | null {
    let at = start;
    if (text[at - 1] in CLOSING) at--;
    if (text[at - 1] !== '.') return null;
    const end = at - 1;
    const open = OPENING[text[end - 1]];
    if (open) {
      const from = Math.max(0, end - 1 - MAX_QUOTED_CHARS);
      const found = text.slice(from, end - 1).lastIndexOf(open);
      return found < 0 ? null : { name: text.slice(from + found + 1, end - 1), start: from + found, end };
    }
    let from = end;
    while (from > 0 && this.isWord[text.charCodeAt(from - 1)]) from--;
    return from === end ? null : { name: text.slice(from, end), start: from, end };
  }

  /** The name after the dot after `end`. */
  private segmentAfter(text: string, end: number): Segment | null {
    let at = end;
    if (text[at] in OPENING) at++;
    if (text[at] !== '.') return null;
    const start = at + 1;
    const close = CLOSING[text[start]];
    if (close) {
      const found = text.slice(start + 1, start + 1 + MAX_QUOTED_CHARS).indexOf(close);
      return found < 0 ? null : { name: text.slice(start + 1, start + 1 + found), start, end: start + found + 2 };
    }
    const to = this.wordEnd(text, start);
    return to === start ? null : { name: text.slice(start, to), start, end: to };
  }
}

/** For sections that come in parts: the index of the vocabulary is built once. */
export function sectionMatcher(vocabulary: SectionVocabulary, { generalShare = GENERAL_SHARE }: { generalShare?: number } = {}): (section: MatchableSection) => SectionMatch {
  const matcher = new SectionMatcher(vocabulary, generalShare);
  return (section) => matcher.match(section);
}

/** The same by the names alone: the places in the vocabulary of the tables a section names, whatever it is about. */
export function tablesNamedIn(vocabulary: SectionVocabulary): (section: MatchableSection) => Iterable<number> {
  const matcher = new SectionMatcher(vocabulary);
  return (section) => matcher.find(section).keys();
}

export const matchSections = (sections: readonly MatchableSection[], vocabulary: SectionVocabulary): SectionMatch[] => sections.map(sectionMatcher(vocabulary));
