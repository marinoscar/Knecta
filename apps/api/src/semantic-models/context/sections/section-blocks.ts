/**
 * What a section is packed from (SCE.4, #1338): blocks, the pieces of a text
 * that are never cut. The blocks of a text lie end to end over all of it, so
 * the sections packed from them hold every character of it. Pure.
 */

/** A section is closed once it has this many characters. */
export const MIN_SECTION_CHARS = 2_000;
/** A block joins a section only within this many; one block can be longer. */
export const MAX_SECTION_CHARS = 6_000;
/** Lines without an empty line between them are no paragraph beyond this: they are cut at a line end. */
export const MAX_PARAGRAPH_CHARS = 24_000;

export interface Range {
  start: number;
  /** Exclusive. */
  end: number;
}

export interface Block extends Range {
  /** The headings the block stands under; blocks under different ones are never in one section. */
  heading: string | null;
  /** Of a block that is itself a heading: 1 is the highest. */
  level?: number;
}

/** The lines of a range, each with its line end. */
export function* linesOf(text: string, { start, end }: Range): Generator<Range> {
  for (let at = start; at < end; ) {
    const found = text.indexOf('\n', at);
    const next = found < 0 || found >= end ? end : found + 1;
    yield { start: at, end: next };
    at = next;
  }
}

export const sizeOf = ({ start, end }: Range): number => end - start;

/** A range that is not cut further, unless it is too long to be a paragraph. */
export function* wholeOrLines(text: string, range: Range): Generator<Range> {
  if (sizeOf(range) > MAX_PARAGRAPH_CHARS) yield* linesOf(text, range);
  else yield range;
}

/** A heading on one line, of at most 200 characters and without half of a character pair. */
export const headingText = (text: string): string =>
  [...text.slice(0, 400).replace(/\p{Surrogate}/gu, '').replace(/\s+/g, ' ').trim()].slice(0, 200).join('');

/** Between the headings of a path. */
export const HEADING_SEPARATOR = ' > ';
export const joinHeadings = (parts: readonly (string | null)[]): string | null => parts.filter(Boolean).join(HEADING_SEPARATOR) || null;

export interface Packing {
  min: number;
  max: number;
  maxBlocks: number;
}

export const PARAGRAPHS: Packing = { min: MIN_SECTION_CHARS, max: MAX_SECTION_CHARS, maxBlocks: Infinity };

interface OpenSection extends Block {
  blocks: number;
  /** It starts with a heading, so it does not join the section before it. */
  opensWithHeading: boolean;
}

/**
 * Packs blocks into sections. A heading stays with the text after it, and one
 * with no text of its own with the heading below it.
 */
export function* packBlocks(blocks: Iterable<Block>, { min, max, maxBlocks }: Packing): Generator<Block> {
  // Waits, because the last piece under a heading joins it when it is small
  let closed: OpenSection | null = null;
  let open: OpenSection | null = null;

  const joins = (section: OpenSection, block: Block): boolean => {
    // So far it is a heading only
    if (section.level !== undefined) return block.level === undefined || block.level > section.level;
    if (block.level !== undefined || block.heading !== section.heading || section.blocks >= maxBlocks) return false;
    return sizeOf(section) < min && block.end - section.start <= max;
  };
  const isTailOf = (before: OpenSection, section: OpenSection): boolean =>
    Number.isFinite(min) && !section.opensWithHeading && section.heading === before.heading && sizeOf(section) < min && section.end - before.start <= max;

  function* close(section: OpenSection): Generator<Block> {
    if (closed && isTailOf(closed, section)) {
      closed.end = section.end;
      return;
    }
    if (closed) yield closed;
    closed = section;
  }

  for (const block of blocks) {
    if (open && joins(open, block)) {
      open.end = block.end;
      open.heading = block.heading;
      open.level = block.level;
      open.blocks++;
      continue;
    }
    if (open) yield* close(open);
    open = { ...block, blocks: 1, opensWithHeading: block.level !== undefined };
  }
  if (open) yield* close(open);
  if (closed) yield closed;
}
