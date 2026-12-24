/**
 * SMC.7 (#642): the generation context as an ordered list of parts, each a
 * text or the text of a file. There is no length limit: nothing here cuts a
 * text, and the only bound is the transport limit of the routes.
 *
 * The text is never logged or audited: only ids and lengths are.
 */
import { z } from 'zod';

export const CONTEXT_PART_KINDS = ['text', 'file'] as const;
export type ContextPartKind = (typeof CONTEXT_PART_KINDS)[number];

export interface ContextPartContent {
  kind: ContextPartKind;
  /** The file name, or empty. */
  title: string;
  text: string;
}

export const MAX_CONTEXT_PART_TITLE = 500;

/**
 * Text PostgreSQL can store: no NUL character and no half of a surrogate
 * pair. The messages never repeat the text.
 */
const storable = (max?: number) =>
  (max === undefined ? z.string() : z.string().max(max)).refine((s) => !s.includes('\u0000') && !/\p{Surrogate}/u.test(s), {
    message: 'The text holds a character that cannot be stored (NUL or half of a character pair); is it a text file?',
  });

/** A context given as one text. No length limit. */
export const contextTextSchema = storable();

export const contextPartSchema = z
  .object({
    kind: z.enum(CONTEXT_PART_KINDS),
    title: storable(MAX_CONTEXT_PART_TITLE).default(''),
    text: contextTextSchema,
  })
  .strict();

export const contextPartsSchema = z.array(contextPartSchema);

const isBlank = (text: string) => text.trim().length === 0;

/** Parts that hold something to read; every other part is kept exactly as it was sent. */
export function readableParts<T extends ContextPartContent>(parts: readonly T[]): T[] {
  return parts.filter((p) => !isBlank(p.text));
}

/** A context given as one text, as parts: one untitled text part, or none when it is blank. */
export function textAsParts(text: string | null | undefined): ContextPartContent[] {
  return typeof text === 'string' && !isBlank(text) ? [{ kind: 'text', title: '', text }] : [];
}

/**
 * The text every AI step reads: the parts in order, separated by a blank
 * line, a file preceded by a line with its name. One text part is exactly its
 * own text. Null when there is nothing to read.
 */
export function joinContextParts(parts: readonly ContextPartContent[]): string | null {
  const texts = readableParts(parts).map((p) =>
    p.kind === 'file' ? `### File: ${p.title.replace(/\s+/g, ' ').trim()}\n${p.text}` : p.text,
  );
  return texts.length > 0 ? texts.join('\n\n') : null;
}

/** Same parts in the same order (who added them aside). */
export function sameParts(a: readonly ContextPartContent[], b: readonly ContextPartContent[]): boolean {
  return a.length === b.length && a.every((p, i) => p.kind === b[i].kind && p.title === b[i].title && p.text === b[i].text);
}

/** Parts read back from the JSON of `semantic_model_runs.context_parts`; null when the run stored none. */
export function storedRunParts(value: unknown): ContextPartContent[] | null {
  const parsed = contextPartsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
