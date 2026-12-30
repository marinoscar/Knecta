/**
 * The blocks of written text (SCE.4, #1338): headings and paragraphs. A
 * paragraph ends at an empty line. A table or a list is one paragraph, but for
 * a long one, whose rows or entries are blocks. Pure.
 */
import { headingText, joinHeadings, linesOf, MAX_PARAGRAPH_CHARS, MAX_SECTION_CHARS, sizeOf, wholeOrLines, type Block, type Range } from './section-blocks';

interface Heading {
  level: number;
  title: string;
}

interface Paragraph extends Range {
  heading?: Heading;
}

const UNDERLINE = /^ {0,3}(={2,}|-{2,})[ \t]*\r?\n?$/;
/** Text that a line of dashes below it does not make a heading. */
const NO_TITLE = /^\s*(?:[|>#]|[-*+]\s|\d{1,9}[.)]\s)/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const MAX_TITLE_CHARS = 200;

/** `# Title`, or a line underlined with `===` or `---` that starts a paragraph. `end`: where the heading ends. */
function headingAt(text: string, line: Range, startsParagraph: boolean): (Heading & { end: number }) | null {
  const start = text.slice(line.start, Math.min(line.end, line.start + 400));
  const marks = /^ {0,3}(#{1,6})[ \t]+(?=\S)/.exec(start);
  if (marks) {
    const title = headingText(start.slice(marks[0].length)).replace(/ #+$/, '');
    return { level: marks[1].length, title, end: line.end };
  }
  if (!startsParagraph || sizeOf(line) > MAX_TITLE_CHARS || line.end >= text.length || NO_TITLE.test(start)) return null;
  const [next] = linesOf(text, { start: line.end, end: Math.min(text.length, line.end + MAX_TITLE_CHARS) });
  const underline = UNDERLINE.exec(text.slice(next.start, next.end));
  return underline && { level: underline[1][0] === '=' ? 1 : 2, title: headingText(start), end: next.end };
}

/** The first character of a line that is no white space; empty for an empty line. */
function firstOf(text: string, { start, end }: Range): string {
  let i = start;
  while (i < end && (text.charCodeAt(i) <= 32 || (text.charCodeAt(i) > 127 && /\s/.test(text[i])))) i++;
  return i < end ? text[i] : '';
}

function* paragraphsOf(text: string, withHeadings: boolean): Generator<Paragraph> {
  let open: Paragraph = { start: 0, end: 0 };
  let filled = false;
  let blank = false;
  let fence: { mark: string; start: number } | null = null;
  let headingEnd = 0;
  for (const line of linesOf(text, { start: 0, end: text.length })) {
    // The underline of a heading
    if (line.start < headingEnd) continue;
    const first = firstOf(text, line);
    const fenced = withHeadings && (first === '`' || first === '~') ? FENCE.exec(text.slice(line.start, line.end))?.[1] : undefined;
    // Code can hold empty lines and `#`; a fence that nobody closes ends by itself
    if (fence && line.start - fence.start > MAX_PARAGRAPH_CHARS) fence = null;
    if (fence) {
      if (fenced?.startsWith(fence.mark)) fence = null;
      continue;
    }
    if (first === '') {
      blank = true;
      continue;
    }
    const startsParagraph = !filled || blank || open.heading !== undefined;
    const heading = withHeadings && (startsParagraph || first === '#') ? headingAt(text, line, startsParagraph) : null;
    if (filled && (startsParagraph || heading)) {
      yield { ...open, end: line.start };
      open = { start: line.start, end: 0 };
    }
    if (heading) {
      headingEnd = heading.end;
      open.heading = heading;
    }
    filled = true;
    blank = false;
    if (fenced) fence = { mark: fenced, start: line.start };
  }
  yield { ...open, end: text.length };
}

/**
 * The level of the title of a document: its first line is the only heading of
 * that level or above. Every section stands under it, so none is named by it.
 */
function titleLevelOf(text: string): number | null {
  let title: number | null = null;
  let first = true;
  for (const { heading } of paragraphsOf(text, true)) {
    if (first) title = heading?.level ?? null;
    else if (title === null || (heading && heading.level <= title)) return null;
    first = false;
  }
  return title;
}

type OpensRow = (line: string, before: string) => boolean;

/** A row of a table, but not the line under its head, or an entry of a list. */
const opensMarkdownRow: OpensRow = (line) => (/^\s*\|/.test(line) ? !/^[\s|:-]+$/.test(line) : /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]/.test(line));
/** The line after the end of a statement. */
const opensStatement: OpensRow = (_line, before) => before.trimEnd().endsWith(';');

/** A long paragraph at its rows. */
function* rowsOf(text: string, paragraph: Range, opensRow: OpensRow): Generator<Range> {
  if (sizeOf(paragraph) <= MAX_SECTION_CHARS) return yield paragraph;
  let start = paragraph.start;
  let before = '';
  for (const line of linesOf(text, paragraph)) {
    const content = text.slice(line.start, line.end);
    if (line.start > start && opensRow(content, before)) {
      yield* wholeOrLines(text, { start, end: line.start });
      start = line.start;
    }
    before = content;
  }
  yield* wholeOrLines(text, { start, end: paragraph.end });
}

/** Of Markdown and text. A block stands under its heading and those above it, without the title of the document. */
export function* markdownBlocks(text: string): Generator<Block> {
  const titleLevel = titleLevelOf(text);
  const above: Heading[] = [];
  let heading: string | null = null;
  for (const paragraph of paragraphsOf(text, true)) {
    const own = paragraph.heading;
    if (!own) {
      for (const range of rowsOf(text, paragraph, opensMarkdownRow)) yield { ...range, heading };
      continue;
    }
    while (above.length > 0 && above[above.length - 1].level >= own.level) above.pop();
    heading = joinHeadings([...above.map((h) => h.title), own.title]);
    if (own.level !== titleLevel) above.push(own);
    yield { start: paragraph.start, end: paragraph.end, heading, level: own.level };
  }
}

/** Of a PDF, whose pages are paragraphs apart, and of SQL. */
export function* plainBlocks(text: string, isSql: boolean): Generator<Block> {
  for (const paragraph of paragraphsOf(text, false)) {
    for (const range of rowsOf(text, paragraph, isSql ? opensStatement : opensMarkdownRow)) yield { ...range, heading: null };
  }
}
