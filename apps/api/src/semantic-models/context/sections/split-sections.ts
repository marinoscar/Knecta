/**
 * Splits the text of a context part into sections (SCE.4, #1338;
 * docs/specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md, "Sections"). Pure, no model
 * call. The texts of the sections of a part, one after the other, are the text
 * of the part, character for character.
 */
import { createHash } from 'crypto';
import type { ContextPartKind } from '../context-parts';
import { contentId } from '../content-id';
import { csvBlocks, CSV_ROWS, jsonBlocks, yamlBlocks } from './data-blocks';
import { markdownBlocks, plainBlocks } from './prose-blocks';
import { packBlocks, PARAGRAPHS, type Block, type Range } from './section-blocks';

/** Raised with every change of these rules: older sections are then made again. 2: their ids are made from their text (#1348). */
export const SECTIONS_SPLITTER_VERSION = 2;

export interface SectionSource {
  kind: ContextPartKind;
  /** The file name of a file; its ending says how it is split. */
  title: string;
  text: string;
  /** Of a PDF: the offset where each page starts. */
  pageStarts: readonly number[] | null;
}

export interface SectionDraft {
  heading: string | null;
  pageFrom: number | null;
  pageTo: number | null;
  text: string;
}

export const sectionHash = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * The id of a section: the same in a run, which splits in memory, and in the
 * rows of the part. So the provenance of an element can name a section that is
 * stored only later; another text at its place has another id (#1348).
 */
export const sectionIdOf = (partId: string, position: number, contentHash: string): string => contentId(`semantic-model-context-section:${partId}:${position}:${contentHash}`);

function sectionsOf({ kind, title, text, pageStarts }: SectionSource): Iterable<Range & { heading: string | null }> {
  // What a person typed is never split
  if (kind === 'text') return [{ start: 0, end: text.length, heading: null }];
  const packed = (blocks: Iterable<Block>, packing = PARAGRAPHS) => packBlocks(blocks, packing);
  if (pageStarts) return packed(plainBlocks(text, false));
  if (kind === 'sql') return packed(plainBlocks(text, true));
  switch (/\.([^.]+)$/.exec(title.trim().toLowerCase())?.[1]) {
    case 'csv':
      return packed(csvBlocks(text), CSV_ROWS);
    case 'json':
      return packed(jsonBlocks(text));
    case 'yaml':
    case 'yml':
      return packed(yamlBlocks(text));
    default:
      return packed(markdownBlocks(text));
  }
}

/** The page of a place in the text, from 1; a page without text starts where the next one does, and is never named. */
function pageAt(pageStarts: readonly number[], offset: number): number {
  let low = 0;
  let high = pageStarts.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (pageStarts[middle] <= offset) low = middle + 1;
    else high = middle;
  }
  return Math.max(1, low);
}

/** Made one by one, so that the caller can store them and let others run in between. A text of white space has none. */
export function* splitSections(source: SectionSource): Generator<SectionDraft> {
  if (source.text.trim() === '') return;
  const { pageStarts } = source;
  for (const { start, end, heading } of sectionsOf(source)) {
    const text = source.text.slice(start, end);
    const last = start + text.trimEnd().length - 1;
    yield {
      heading,
      pageFrom: pageStarts && pageAt(pageStarts, start),
      pageTo: pageStarts && pageAt(pageStarts, Math.max(start, last)),
      text,
    };
  }
}
