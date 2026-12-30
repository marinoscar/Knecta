/**
 * The number format a model proposes at generation (NF.6, #1490;
 * docs/specs/NUMBER-FORMATS.md, "Proposed at generation"): the shape the model
 * answers, and the code that decides what of it is kept. A bad proposal is no
 * format, never an error. Pure.
 */
import { z } from 'zod';
import { MAX_DECIMALS } from '../../../common/format/number-format';
import { statesCurrency } from './currency-mentions';
import { NUMBER_FORMAT_KINDS, StoredNumberFormat, StoredNumberFormatSchema, WHOLE_NUMBER_KINDS } from './number-format-value';

/**
 * The structured-output shape: every key required, `null` when it does not
 * apply. No range here: some providers refuse them, so code checks them.
 */
export const NumberFormatProposalSchema = z
  .object({
    kind: z.enum(NUMBER_FORMAT_KINDS),
    decimals: z.number().int().nullable().describe('Decimals to show; null when the kind has a fixed number or none is evident'),
    currency: z.string().nullable().describe('ISO 4217 code, only for an amount whose currency is stated; else null'),
    percent_scale: z.enum(['fraction', 'percent']).nullable().describe('Only for a percent: fraction when 0.5 means 50%'),
    unit: z.string().nullable().describe('Only for the kind unit, for example kg'),
  })
  .nullable()
  .describe('How the number is written; null unless the evidence is clear');

/**
 * `number_format` as an answer schema holds it: the same shape is sent to the
 * provider, but reading an answer never fails on it. The OpenAI client parses a
 * strict reply with the schema it was given and throws, so a missing or wrong
 * value passes through as it is, for `acceptProposedFormat` to judge.
 */
export const NumberFormatAnswerSchema = NumberFormatProposalSchema.catch(({ input }) => input as never);
// A `catch` counts as optional, which would take the key out of `required` in the schema of a tool call
NumberFormatAnswerSchema.isOptional = () => false;

export interface FormatEvidence {
  /** The generation context the call was given. */
  context: string;
  /** Names and comments of the columns behind the value. */
  texts: (string | null | undefined)[];
  /** False for a column that does not hold numbers. */
  numeric: boolean;
  /** Smallest and largest value the profile saw. Warehouse values: compared, never kept. */
  min?: string | null;
  max?: string | null;
}

/** "amountUsd" reads as "amount Usd". */
const splitCamelCase = (text: string) => text.replace(/([a-z0-9])([A-Z])/g, '$1 $2');

function numbersOf(...values: (string | null | undefined)[]): number[] {
  return values.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map(Number).filter(Number.isFinite);
}

/**
 * The format to store for a proposal, or null: nothing was proposed, or the
 * whole proposal breaks a rule of a stored format or contradicts the profile.
 * A currency nothing states is left out and the rest stays.
 */
export function acceptProposedFormat(proposed: unknown, evidence: FormatEvidence): StoredNumberFormat | null {
  const read = NumberFormatProposalSchema.safeParse(proposed);
  if (!read.success || !read.data || !evidence.numeric) return null;
  const { kind, decimals, currency, percent_scale: percentScale, unit } = read.data;

  // Values the kind does not take are left out
  const cleaned = StoredNumberFormatSchema.safeParse({
    kind,
    ...(typeof decimals === 'number' && !WHOLE_NUMBER_KINDS.includes(kind) ? { decimals: Math.min(MAX_DECIMALS, Math.max(0, decimals)) } : {}),
    ...(kind === 'amount' && currency?.trim() ? { currency: currency.trim().toUpperCase() } : {}),
    ...(kind === 'percent' && percentScale ? { percent_scale: percentScale } : {}),
    ...(kind === 'unit' && unit?.trim() ? { unit: unit.trim() } : {}),
  });
  if (!cleaned.success) return null;
  const format = cleaned.data;

  const seen = numbersOf(evidence.min, evidence.max);
  if (format.kind === 'year' && seen.some((v) => v < 1900 || v > 2100)) return null;
  if (format.percent_scale === 'fraction' && seen.some((v) => Math.abs(v) > 10)) return null;

  if (format.currency) {
    const texts = [evidence.context, ...evidence.texts.map((t) => (t ? splitCamelCase(t) : ''))];
    if (!texts.some((text) => statesCurrency(text, format.currency!))) delete format.currency;
  }
  return format;
}
