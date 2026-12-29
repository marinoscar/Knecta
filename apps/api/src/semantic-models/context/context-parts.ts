/**
 * SMC.7 (#642): the generation context as an ordered list of parts, each a
 * text or the text of a file. A file that could not be read has an empty text:
 * it is in the list with its reason, and not in what the AI reads. There is no length limit: nothing here cuts a
 * text, and the only bound is the transport limit of the routes.
 *
 * The text is never logged or audited: only ids and lengths are.
 */
import { z } from 'zod';

/** `sql`: a file of SQL. */
export const CONTEXT_PART_KINDS = ['text', 'file', 'sql'] as const;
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
export const storable = (max?: number, text = z.string()) =>
  (max === undefined ? text : text.max(max)).refine((s) => !s.includes('\u0000') && !/\p{Surrogate}/u.test(s), {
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

/**
 * A part as `PUT …/context` takes it (SCE.3, #1337). With the `id` of a stored
 * part and no `text`, that part stays as it is stored: so a file travels, whose
 * text is not sent back, and so a file that was uploaded is saved.
 */
export const contextPartWriteSchema = contextPartSchema
  .extend({
    id: z.string().uuid().optional(),
    kind: z.enum(CONTEXT_PART_KINDS).optional(),
    text: contextTextSchema.optional(),
  })
  .strict()
  .superRefine((part, ctx) => {
    const required = part.text === undefined ? (part.id ? [] : ['text']) : part.kind ? [] : ['kind'];
    for (const key of required) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'Required' });
  });
export type ContextPartWrite = z.infer<typeof contextPartWriteSchema>;

/** White space as `\s` has it, by character code: a text can have millions of words. */
const isSpace = (code: number) =>
  code <= 32
    ? code === 32 || (code >= 9 && code <= 13)
    : code === 0xa0 || code === 0x1680 || (code >= 0x2000 && code <= 0x200a) || code === 0x2028 || code === 0x2029 || code === 0x202f || code === 0x205f || code === 0x3000 || code === 0xfeff;

/** The words of a file, shown beside its name: runs of anything but white space. Null for one without text. */
export function countWords(text: string): number | null {
  let words = 0;
  let inWord = false;
  for (let i = 0; i < text.length; i++) {
    const space = isSpace(text.charCodeAt(i));
    if (!space && !inWord) words++;
    inWord = !space;
  }
  return words || null;
}

export const isBlank = (text: string) => text.trim().length === 0;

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
    p.kind !== 'text' ? `### File: ${p.title.replace(/\s+/g, ' ').trim()}\n${p.text}` : p.text,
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
