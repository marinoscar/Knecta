/**
 * The blocks of CSV, JSON and YAML (SCE.4, #1338): rows, or the entries of the
 * document. An entry too long for a section is cut into its own entries, whose
 * heading is then its name. A file that is not what its name says is cut by
 * the same rules as far as they hold. Pure.
 */
import { headingText, joinHeadings, linesOf, MAX_PARAGRAPH_CHARS, MAX_SECTION_CHARS, sizeOf, wholeOrLines, type Block, type Packing, type Range } from './section-blocks';

/** A section of a CSV file has this many rows, or fewer long ones. */
export const CSV_ROWS: Packing = { min: Infinity, max: MAX_SECTION_CHARS, maxBlocks: 200 };

const QUOTE = 34;
const LINE_END = 10;

/** A row can go over several lines inside quotes. */
export function* csvBlocks(text: string): Generator<Block> {
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === QUOTE) quoted = !quoted;
    // A quote that nobody closes ends by itself
    else if (code === LINE_END && (!quoted || i - start > MAX_PARAGRAPH_CHARS)) {
      quoted = false;
      yield { start, end: i + 1, heading: null };
      start = i + 1;
    }
  }
  if (start < text.length) yield { start, end: text.length, heading: null };
}

/** An entry with the marks around it. `from`: where its own text starts. */
interface Entry extends Range {
  from: number;
}

interface Format {
  /** Of the document. */
  top(text: string): Iterable<Entry>;
  entriesOf(text: string, entry: Entry): Iterable<Entry>;
  nameOf(text: string, entry: Entry): string | null;
}

/** Deeper entries stay whole. */
const MAX_DEPTH = 8;

function* entryBlocks(text: string, format: Format, entries: Iterable<Entry>, heading: string | null, depth: number): Generator<Block> {
  for (const entry of entries) {
    if (sizeOf(entry) <= MAX_SECTION_CHARS) {
      yield { start: entry.start, end: entry.end, heading };
      continue;
    }
    let cut = false;
    if (depth < MAX_DEPTH) {
      const own = joinHeadings([heading, format.nameOf(text, entry)]);
      for (const block of entryBlocks(text, format, format.entriesOf(text, entry), own, depth + 1)) {
        cut = true;
        yield block;
      }
    }
    if (!cut) for (const range of wholeOrLines(text, entry)) yield { ...range, heading };
  }
}

// ─── JSON ────────────────────────────────────────────────────────────────────

/** The place after the text in quotes that starts at `at`. */
function afterString(text: string, at: number, end: number): number {
  for (let i = at + 1; i < end; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '"') return i + 1;
  }
  return end;
}

/** Where the first list or object starts, or -1. */
function opening(text: string, { from, end }: Entry): number {
  for (let i = from; i < end; ) {
    const c = text[i];
    if (c === '{' || c === '[') return i;
    i = c === '"' ? afterString(text, i, end) : i + 1;
  }
  return -1;
}

/** The entries of the first list or object of `entry`; the marks around it go with the first and the last one. */
function* jsonEntries(text: string, entry: Entry): Generator<Entry> {
  const open = opening(text, entry);
  if (open < 0) return;
  let { start } = entry;
  let from = open + 1;
  let depth = 1;
  for (let i = open + 1; i < entry.end && depth > 0; ) {
    const c = text[i];
    if (c === '"') {
      i = afterString(text, i, entry.end);
      continue;
    }
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') depth--;
    i++;
    if (c !== ',' || depth !== 1) continue;
    // The line end goes with the entry it ends
    while (i < entry.end && (text[i] === ' ' || text[i] === '\r')) i++;
    if (text[i] === '\n' && i < entry.end) i++;
    yield { start, end: i, from };
    start = from = i;
  }
  if (start < entry.end) yield { start, end: entry.end, from };
}

/** Whether something follows the first list or object: then each line is one, or the file is no JSON. */
function severalValues(text: string): boolean {
  const open = opening(text, { start: 0, end: text.length, from: 0 });
  if (open < 0) return true;
  let depth = 0;
  for (let i = open; i < text.length; ) {
    const c = text[i];
    if (c === '"') {
      i = afterString(text, i, text.length);
      continue;
    }
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') depth--;
    i++;
    if (depth === 0) return /\S/.test(text.slice(i));
  }
  return false;
}

const JSON_TEXT = '"((?:[^"\\\\]|\\\\.){1,150})"';
const KEY = new RegExp(`^\\s*${JSON_TEXT}\\s*:`);
/** An object of a list is named by its first property: `{ "name": "ORDERS", … }`. */
const FIRST_PROPERTY = new RegExp(`^\\s*\\{\\s*${JSON_TEXT}\\s*:\\s*${JSON_TEXT}`);

const JSON_FORMAT: Format = {
  *top(text) {
    const whole = { start: 0, end: text.length, from: 0 };
    if (!severalValues(text)) return yield* jsonEntries(text, whole);
    for (const line of linesOf(text, whole)) yield { ...line, from: line.start };
  },
  entriesOf: jsonEntries,
  nameOf(text, { from }) {
    const start = text.slice(from, from + 600);
    const key = KEY.exec(start);
    if (key) return headingText(key[1]);
    const property = FIRST_PROPERTY.exec(start);
    return property && headingText(`${property[1]}: ${property[2]}`);
  },
};

// ─── YAML ────────────────────────────────────────────────────────────────────

/** Spaces before the first character of a line; null for an empty one. */
function indentOf(text: string, { start, end }: Range): number | null {
  let i = start;
  while (i < end && (text[i] === ' ' || text[i] === '\t')) i++;
  return i === end || text[i] === '\n' || text[i] === '\r' ? null : i - start;
}

/** A comment and the line between two documents go with the entry after them. */
const leadsToEntry = (text: string, line: Range, indent: number) => text[line.start + indent] === '#' || (indent === 0 && text.startsWith('---', line.start));

/** The entries at the indentation of the first line that has content, from `from` on; none unless it is deeper than `below`. */
function* yamlEntriesFrom(text: string, tile: Range, from: number, below: number): Generator<Entry> {
  let { start } = tile;
  let base: number | null = null;
  let own: number | null = null;
  for (const line of linesOf(text, { start: from, end: tile.end })) {
    const indent = indentOf(text, line);
    if (indent === null) continue;
    if (base === null) {
      if (indent <= below) return;
      base = indent;
    }
    if (indent > base) continue;
    if (own !== null) {
      yield { start, end: line.start, from: own };
      start = line.start;
      own = null;
    }
    if (!leadsToEntry(text, line, indent)) own = line.start;
  }
  if (base !== null && start < tile.end) yield { start, end: tile.end, from: own ?? start };
}

const firstLine = (text: string, { from, end }: Entry): Range => {
  const [line] = linesOf(text, { start: from, end });
  return line;
};

const YAML_FORMAT: Format = {
  top: (text) => yamlEntriesFrom(text, { start: 0, end: text.length }, 0, -1),
  entriesOf(text, entry) {
    const line = firstLine(text, entry);
    return yamlEntriesFrom(text, entry, line.end, indentOf(text, line) ?? 0);
  },
  nameOf(text, entry) {
    const { start, end } = firstLine(text, entry);
    return headingText(text.slice(start, Math.min(end, start + 300)).trim().replace(/^(?:- +)+/, '').replace(/:$/, '')) || null;
  },
};

export const jsonBlocks = (text: string): Generator<Block> => entryBlocks(text, JSON_FORMAT, JSON_FORMAT.top(text), null, 0);
export const yamlBlocks = (text: string): Generator<Block> => entryBlocks(text, YAML_FORMAT, YAML_FORMAT.top(text), null, 0);
