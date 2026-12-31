/**
 * Structured answer of one `describe_datasets` call (SMQ.6, #314) and the
 * code that turns it into an Ossie dataset. The model proposes labels,
 * descriptions, synonyms and `is_time`; code decides everything else:
 * dataset name, source, keys, which fields exist and their expressions.
 */
import { z } from 'zod';
import type { OSIAIContext, OSIDataset, OSIField } from '../osi/types';
import { setKnectaValues } from '../osi/knecta-extensions';
import { NumberFormatAnswerSchema } from '../osi/number-format-proposal';
import { NUMBER_FORMAT_VALUE, StoredNumberFormat } from '../osi/number-format-value';
import { formatDatasetSource } from '../../sources/dataset-source';
import type { ColumnProfile, TableProfile } from '../profile/table-profile';
import { resolveTimeFlag } from '../utils/time-flag';

export const MAX_SYNONYMS = 10;
export const MAX_SYNONYM_LENGTH = 100;

/** Longest instruction of a field, in characters; a longer one is dropped. */
export const MAX_FIELD_INSTRUCTIONS_LENGTH = 500;

/** The description code writes for a column that is empty in every sampled row. */
export const ALL_EMPTY_DESCRIPTION = 'No description: the column is empty in every row';

/** As `NumberFormatAnswerSchema`: a missing or wrong instruction never fails the reading of an answer. */
const FieldInstructionsAnswerSchema = z
  .string()
  .nullable()
  .describe('At most two sentences, only when the values show one meaning stored in several forms: the issue, one example, what to do; else null')
  .catch(({ input }) => input as never);
FieldInstructionsAnswerSchema.isOptional = () => false;

export const DescribeFieldSchema = z.object({
  name: z.string().min(1).describe('The column name, exactly as given'),
  label: z.string().min(1).max(200).describe('Short human-readable label'),
  description: z
    .string()
    .max(2000)
    .nullable()
    .describe('What the column holds, from the evidence; null when the meaning is unknown'),
  is_time: z.boolean().describe('True only for a date or time column, or text holding dates'),
  synonyms: z
    .array(z.string())
    .max(MAX_SYNONYMS)
    .describe('0-5 words a business user would type for this column (alternate terms, expanded abbreviation, domain words); empty when the meaning is unknown'),
  number_format: NumberFormatAnswerSchema,
  instructions: FieldInstructionsAnswerSchema,
});

export const DescribeOutputSchema = z.object({
  dataset: z.object({
    name: z.string().min(1).describe('The table name, exactly as given'),
    label: z.string().min(1).max(200),
    description: z.string().max(4000).nullable(),
    synonyms: z.array(z.string()).max(MAX_SYNONYMS),
    instructions: z
      .string()
      .max(2000)
      .nullable()
      .describe('A short note for an analyst querying this table; null when there is nothing evidenced to say'),
  }),
  fields: z.array(DescribeFieldSchema),
});

/**
 * How an answer is read: a proposed number format or field instruction that is
 * absent or wrong never rejects the answer (`acceptProposedFormat` and
 * `acceptFieldInstructions` decide on them).
 */
const ReadDescribeOutputSchema = DescribeOutputSchema.extend({
  fields: z.array(DescribeFieldSchema.extend({ number_format: z.unknown(), instructions: z.unknown() })),
});

export type DescribeOutput = z.infer<typeof ReadDescribeOutputSchema>;
export type DescribeField = DescribeOutput['fields'][number];

/** Validation of one answer against the schema and the columns the call covered. */
export type DescribeValidation =
  | { ok: true; value: DescribeOutput; unknownFields: string[] }
  | { ok: false; error: string; value?: DescribeOutput };

function formatZodError(error: z.ZodError): string {
  return error.issues
    .slice(0, 20)
    .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('; ');
}

/**
 * Validate a candidate answer: schema first, then coverage of the batch's
 * columns. A field name that is not a column is dropped (sanitised) and
 * counted, never an error. Missing columns are an error, so the retry can be
 * told which ones. Pure.
 */
export function validateDescribeAnswer(candidate: unknown, batchColumns: string[]): DescribeValidation {
  const parsed = ReadDescribeOutputSchema.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, error: formatZodError(parsed.error) };
  }
  const wanted = new Map(batchColumns.map((c) => [c.toLowerCase(), c]));
  const seen = new Set<string>();
  const unknownFields: string[] = [];
  const fields: DescribeField[] = [];
  for (const f of parsed.data.fields) {
    const key = f.name.trim().toLowerCase();
    const column = wanted.get(key);
    if (!column) {
      unknownFields.push(f.name);
      continue;
    }
    if (seen.has(key)) continue; // a repeated field keeps its first answer
    seen.add(key);
    fields.push({ ...f, name: column });
  }
  const value = { ...parsed.data, fields };
  const missing = batchColumns.filter((c) => !seen.has(c.toLowerCase()));
  if (missing.length > 0) {
    const shown = missing.slice(0, 30).join(', ');
    const more = missing.length > 30 ? ` (+${missing.length - 30} more)` : '';
    return { ok: false, error: `fields: every column must be described; missing: ${shown}${more}`, value };
  }
  return { ok: true, value, unknownFields };
}

/** Comparison key of a name or synonym: lower case, underscores, hyphens and runs of spaces as one space. */
export function synonymKey(text: string): string {
  return text.replace(/[_\s-]+/g, ' ').trim().toLowerCase();
}

/**
 * Clean a synonym list: trimmed, short, unique and at most `MAX_SYNONYMS`.
 * Drops only a synonym that is the raw column or table name itself
 * (case, whitespace and underscores ignored: "Order_Dt" for `ord_dt` is not
 * dropped, "ORD DT" is). A synonym equal to the label is kept: it is usually
 * the word a user types (SMS.5, #464). Pure.
 */
export function sanitizeSynonyms(synonyms: string[] | undefined, rawName?: string | null): string[] {
  const own = rawName ? synonymKey(rawName) : null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of synonyms ?? []) {
    const s = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_SYNONYM_LENGTH);
    if (!s) continue;
    const key = synonymKey(s);
    if (key === own || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= MAX_SYNONYMS) break;
  }
  return out;
}

/** Fields of a dataset whose synonym list is empty, for the run report (SMS.5, #464). Pure. */
export function countFieldsWithoutSynonyms(dataset: OSIDataset): number {
  return (dataset.fields ?? []).filter((f) => {
    const synonyms = (f.ai_context as OSIAIContext | undefined)?.synonyms;
    return !Array.isArray(synonyms) || synonyms.length === 0;
  }).length;
}

function cleanText(text: string | null | undefined): string | undefined {
  const t = typeof text === 'string' ? text.trim() : '';
  return t === '' ? undefined : t;
}

/** The instruction to store for a field, or undefined. One about values the model was not shown rests on nothing. Pure. */
export function acceptFieldInstructions(proposed: unknown, shownValues: readonly string[]): string | undefined {
  const text = typeof proposed === 'string' ? cleanText(proposed) : undefined;
  return text && text.length <= MAX_FIELD_INSTRUCTIONS_LENGTH && shownValues.length > 0 ? text : undefined;
}

/** Fields of a dataset with an instruction, for the run report (#1556). Pure. */
export function countFieldsWithInstructions(dataset: OSIDataset): number {
  return (dataset.fields ?? []).filter((f) => !!(f.ai_context as OSIAIContext | undefined)?.instructions).length;
}

/** "order_date" → "Order Date". Pure. */
export function humanizeName(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-.]+/g, ' ')
    .trim()
    .split(/\s+/)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ') || name;
}

export type NeedsReviewReason = 'all_empty' | 'not_described';

export interface NeedsReview {
  elementKey: string;
  reasonCode: NeedsReviewReason;
}

/**
 * What `buildDataset` reads of a table; `name` is the name of the dataset. A `TableProfile` has all of it; a
 * dataset added by hand (SMA.3, #621) fills it from the catalog alone.
 */
export type DatasetTable = Pick<TableProfile, 'schema' | 'table' | 'name' | 'comment' | 'declaredUniqueKeys' | 'uniqueKeyCandidates'> & {
  columns: Pick<ColumnProfile, 'name' | 'kind' | 'isPrimaryKey' | 'comment' | 'dateFormat' | 'allEmpty'>[];
};

/**
 * Build the Ossie dataset of a table from its profile and the merged answers
 * of its batches. Every column becomes exactly one field, in column order.
 * `is_time` is true for a date or time type, or for a text column with a
 * detected date format when the model says so; nothing else (`resolveTimeFlag`,
 * the rule `repair_model` also follows). A column the
 * profile found empty in every row gets the fixed description and is listed
 * for review. Without an answer (no model call) the catalog comments are the
 * descriptions, and nothing is listed as not described. Pure.
 */
export function buildDataset(
  profile: DatasetTable,
  databaseName: string,
  answer?: { dataset: DescribeOutput['dataset']; fields: DescribeField[] },
  /** Accepted number formats by lower-case column name (NF.6). */
  numberFormats?: ReadonlyMap<string, StoredNumberFormat>,
  /** Accepted instructions by lower-case column name (#1556). */
  fieldInstructions?: ReadonlyMap<string, string>,
): { dataset: OSIDataset; needsReview: NeedsReview[] } {
  const byName = new Map((answer?.fields ?? []).map((f) => [f.name.toLowerCase(), f]));
  const needsReview: NeedsReview[] = [];

  const fields: OSIField[] = profile.columns.map((col) => {
    const a = byName.get(col.name.toLowerCase());
    const isTime = resolveTimeFlag(a?.is_time, { temporalType: col.kind === 'temporal', dateFormat: !!col.dateFormat });
    let description = cleanText(answer ? a?.description : col.comment);
    if (col.allEmpty === true) {
      description = ALL_EMPTY_DESCRIPTION;
      needsReview.push({ elementKey: `${profile.name}.${col.name}`, reasonCode: 'all_empty' });
    } else if (answer && !a) {
      needsReview.push({ elementKey: `${profile.name}.${col.name}`, reasonCode: 'not_described' });
    }
    const note = fieldInstructions?.get(col.name.toLowerCase());
    const field: OSIField = {
      name: col.name,
      expression: { dialects: [{ dialect: 'ANSI_SQL', expression: col.name }] },
      ...(isTime ? { dimension: { is_time: true } } : {}),
      label: cleanText(a?.label) ?? humanizeName(col.name),
      ...(description ? { description } : {}),
      ai_context: { synonyms: sanitizeSynonyms(a?.synonyms, col.name), ...(note ? { instructions: note } : {}) } as OSIAIContext,
    };
    const format = numberFormats?.get(col.name.toLowerCase());
    if (format) setKnectaValues(field as unknown as Record<string, unknown>, { [NUMBER_FORMAT_VALUE]: format });
    return field;
  });

  const primaryKey = profile.columns.filter((c) => c.isPrimaryKey).map((c) => c.name);
  // Declared unique constraints first, then single columns unique over the whole table (#775)
  const uniqueKeys = [...(profile.declaredUniqueKeys ?? []), ...profile.uniqueKeyCandidates.map((c) => [c])];
  const instructions = cleanText(answer?.dataset.instructions);
  const description = cleanText(answer ? answer.dataset.description : profile.comment);
  const label = cleanText(answer?.dataset.label) ?? humanizeName(profile.name);
  const dataset: OSIDataset = {
    name: profile.name,
    source: formatDatasetSource({
      database: databaseName,
      schema: profile.schema,
      table: profile.table.slice(profile.schema.length + 1), // `table` is `schema.table`
    }),
    label,
    primary_key: primaryKey,
    ...(uniqueKeys.length > 0 ? { unique_keys: uniqueKeys } : {}),
    ...(description ? { description } : {}),
    ai_context: {
      synonyms: sanitizeSynonyms(answer?.dataset.synonyms, profile.name),
      ...(instructions ? { instructions } : {}),
    } as OSIAIContext,
    fields,
  };
  return { dataset, needsReview };
}
