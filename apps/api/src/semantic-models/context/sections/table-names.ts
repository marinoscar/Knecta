/**
 * The names in a context that can be names of tables (SCE.9, #1343;
 * docs/specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md, "Usage and documents filters").
 * Pure. It only chooses what the catalog is asked for: whether a section names a
 * table that was found is decided by `match-sections.ts`, so every name here is
 * one that the matcher could count.
 */
import { countsAlone, plain, withoutEscapes, type MatchableSection } from './match-sections';
import { HEADING_SEPARATOR } from './section-blocks';

/** Names that one request looks up. */
export const MAX_TABLE_NAMES = 500;
/** Different names kept while a context is read: a large file of data can hold millions of codes, most of them once. */
const MAX_TRACKED = 100_000;
/** No catalog has a longer name. */
const MAX_NAME_CHARS = 255;
/** A longer text in quotes, or a longer heading, is a sentence. */
const MAX_NAME_WORDS = 5;

const WORD = String.raw`[\p{L}\p{N}\p{M}_$]+`;
const PART = String.raw`${WORD}|"[^"\n]{1,200}"|` + '`[^`\\n]{1,200}`' + String.raw`|\[[^\]\n]{1,200}\]`;
/** A name, or several with a dot between them. */
const REFERENCE = new RegExp(`(?:${PART})(?:\\.(?:${PART}))*`, 'gu');
const PARTS = new RegExp(PART, 'gu');
/** A line, a cell or an entry of a list that is one name: `customers | ...`, `- customers: ...`, `customers,email`. */
const LONE_NAME = new RegExp(`(?<=^|[|,;:\\t])[ #>*+-]*(${WORD})[ *]*(?=$|[|,;:\\t\\r])`, 'gmu');

const LETTER = /\p{L}/u;
const NOT_WORD = /[^\p{L}\p{N}\p{M}_$]/u;
/** `order_lines`, `D365`, `OrderLines`. */
const LIKE_AN_IDENTIFIER = /[_$]|\p{L}\p{N}|\p{N}\p{L}|\p{Ll}\p{Lu}/u;
const DIGIT = /\p{N}/u;
/** The word before a table in SQL and in a sentence, and the word after it. */
const BEFORE_A_TABLE: ReadonlySet<string> = new Set(['from', 'join', 'into', 'table', 'view', 'dataset']);
const AFTER_A_TABLE: ReadonlySet<string> = new Set(['table', 'view', 'dataset']);

const isUpper = (word: string) => word === word.toUpperCase() && word !== word.toLowerCase();
const withoutQuotes = (part: string) => (/^["`[]/.test(part) ? part.slice(1, -1) : part);

export interface TableNames {
  /** What looks like a name first, then other words; each part by the number of sections that hold it. */
  names: string[];
  /** Names that look like one were left out. */
  cut: boolean;
}

/** Collects the names of sections that come in parts. */
export class TableNameCollector {
  /** By name in lower case, in the order they were first seen. */
  private readonly seen = new Map<string, { sections: number; likely: boolean }>();
  private full = false;

  add({ heading, text }: MatchableSection): void {
    /** True for a name that looks like one. */
    const found = new Map<string, boolean>();
    this.read(withoutEscapes(text), found);
    if (heading) {
      this.read(withoutEscapes(heading), found);
      // `Order details`: a heading can be a name of several words
      for (const title of heading.split(HEADING_SEPARATOR)) this.note(title, true, found);
    }
    for (const [name, likely] of found) {
      const known = this.seen.get(name);
      if (known) {
        known.sections++;
        known.likely ||= likely;
      } else if (this.seen.size < MAX_TRACKED) {
        this.seen.set(name, { sections: 1, likely });
      } else {
        this.full ||= likely;
      }
    }
    if (this.seen.size >= MAX_TRACKED) this.forgetSingle();
  }

  /** Makes room: the names that only one section has had so far would come last. */
  private forgetSingle(): void {
    for (const [name, { sections, likely }] of this.seen) {
      if (sections > 1) continue;
      this.seen.delete(name);
      this.full ||= likely;
    }
  }

  result(): TableNames {
    const bySections = [...this.seen].sort(([, a], [, b]) => Number(b.likely) - Number(a.likely) || b.sections - a.sections);
    return {
      names: bySections.slice(0, MAX_TABLE_NAMES).map(([name]) => name),
      cut: this.full || bySections[MAX_TABLE_NAMES]?.[1].likely === true,
    };
  }

  private read(text: string, found: Map<string, boolean>): void {
    let before = { word: '', end: -1 };
    for (const match of text.matchAll(REFERENCE)) {
      const [reference] = match;
      const end = match.index + reference.length;
      const parts = reference.match(PARTS)!;
      if (parts.length > 1) {
        // Beside a dot a short or common name counts too, but not the first: what follows it is then a column
        parts.forEach((part, at) => this.note(withoutQuotes(part), true, found, at > 0));
      } else if (NOT_WORD.test(reference)) {
        this.note(withoutQuotes(reference), true, found);
      } else {
        // A piece of a code or a date (`3f2a-9c1e`, `2026-Q1`)
        if (DIGIT.test(reference) && (text[match.index - 1] === '-' || text[end] === '-')) continue;
        const word = reference.toLowerCase();
        const beside = before.end >= 0 && /^\s+$/.test(text.slice(before.end, match.index));
        if (beside && AFTER_A_TABLE.has(word)) this.note(before.word, true, found);
        this.note(reference, LIKE_AN_IDENTIFIER.test(reference) || isUpper(reference) || (beside && BEFORE_A_TABLE.has(before.word)), found);
        before = { word, end };
        continue;
      }
      // Within quotes there can be a sentence or a whole query
      for (const part of parts) if (NOT_WORD.test(part) && NOT_WORD.test(withoutQuotes(part))) this.read(withoutQuotes(part), found);
    }
    for (const [, name] of text.matchAll(LONE_NAME)) this.note(name, true, found);
  }

  private note(name: string, likely: boolean, found: Map<string, boolean>, qualified = false): void {
    if (name.length > MAX_NAME_CHARS || !LETTER.test(name)) return;
    const key = plain(name);
    if (!qualified && !countsAlone(key)) return;
    if (key.split(' ').length > MAX_NAME_WORDS) return;
    if (likely || !found.has(key)) found.set(key, likely);
  }
}
