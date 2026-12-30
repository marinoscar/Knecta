/**
 * The number format a person stored on a field or a metric (NF.4, #1488;
 * docs/specs/NUMBER-FORMATS.md, "In the semantic model"): the Knecta extension
 * value `number_format`. One schema for every write (the structural validator)
 * and one reader. It says how a value is shown and nothing about the data
 * (`KNECTA_PRESENTATION_KEYS`). Pure.
 */
import { z } from 'zod';
import { MAX_DECIMALS, type NumberFormat, type NumberFormatKind } from '../../../common/format/number-format';
import { readKnectaExtension } from './knecta-extensions';

export const NUMBER_FORMAT_VALUE = 'number_format';
export const MAX_UNIT_LENGTH = 20;

export const NUMBER_FORMAT_KINDS = ['year', 'code', 'count', 'amount', 'percent', 'unit', 'number'] as const satisfies readonly NumberFormatKind[];
/** Whole numbers by definition: they take no `decimals`. */
export const WHOLE_NUMBER_KINDS: readonly string[] = ['year', 'code', 'count'];

export const StoredNumberFormatSchema = z
  .object({
    kind: z.enum(NUMBER_FORMAT_KINDS),
    decimals: z.number().int().min(0).max(MAX_DECIMALS).optional(),
    currency: z.string().regex(/^[A-Z]{3}$/, 'must be three capital letters').optional(),
    percent_scale: z.enum(['fraction', 'percent']).optional(),
    unit: z
      .string()
      .min(1)
      .max(MAX_UNIT_LENGTH)
      .regex(/^[^\r\n\u2028\u2029]*$/, 'must be one line')
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const issue = (key: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message });
    if (value.decimals !== undefined && WHOLE_NUMBER_KINDS.includes(value.kind)) issue('decimals', `is not allowed with kind "${value.kind}"`);
    if (value.currency !== undefined && value.kind !== 'amount') issue('currency', 'is allowed only with kind "amount"');
    if (value.kind === 'percent' && value.percent_scale === undefined) issue('percent_scale', 'is required with kind "percent"');
    if (value.kind !== 'percent' && value.percent_scale !== undefined) issue('percent_scale', 'is allowed only with kind "percent"');
    if (value.kind === 'unit' && value.unit === undefined) issue('unit', 'is required with kind "unit"');
    if (value.kind !== 'unit' && value.unit !== undefined) issue('unit', 'is allowed only with kind "unit"');
  });

export type StoredNumberFormat = z.infer<typeof StoredNumberFormatSchema>;

/** What breaks the rules, without any value of the input. */
function problemsOfValue(value: unknown): string[] {
  const parsed = StoredNumberFormatSchema.safeParse(value);
  if (parsed.success) return [];
  return parsed.error.issues.map((issue) => {
    if (issue.code === z.ZodIssueCode.unrecognized_keys) return 'has a key that is not allowed (kind, decimals, currency, percent_scale, unit)';
    const key = issue.path.join('.');
    if (issue.code === z.ZodIssueCode.invalid_enum_value) return `"${key}" must be one of ${issue.options.join(', ')}`;
    if (!key) return 'must be an object';
    return `"${key}" ${issue.code === z.ZodIssueCode.custom || issue.code === z.ZodIssueCode.invalid_string ? issue.message : 'is missing or not valid'}`;
  });
}

/** Why the `number_format` of a field or metric may not be stored; empty when it has none or a valid one. */
export function numberFormatProblems(element: unknown): string[] {
  const value = readKnectaExtension(element)[NUMBER_FORMAT_VALUE];
  return value === undefined ? [] : problemsOfValue(value).map((p) => `${NUMBER_FORMAT_VALUE}: ${p}`);
}

/**
 * The stored format of a field or metric, as the rest of the code knows one
 * (`source: 'model'`). Null when there is none or it breaks the rules; never
 * throws.
 */
export function readNumberFormat(fragment: unknown): NumberFormat | null {
  const parsed = StoredNumberFormatSchema.safeParse(readKnectaExtension(fragment)[NUMBER_FORMAT_VALUE]);
  if (!parsed.success) return null;
  const { kind, decimals, currency, percent_scale: percentScale, unit } = parsed.data;
  return {
    kind,
    ...(decimals !== undefined ? { decimals } : {}),
    ...(currency !== undefined ? { currency } : {}),
    ...(percentScale !== undefined ? { percentScale } : {}),
    ...(unit !== undefined ? { unit } : {}),
    source: 'model',
  };
}
