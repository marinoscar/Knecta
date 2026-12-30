/**
 * Structured answer of `propose_metrics` (SMQ.8, #316) and the code that
 * sanitises it. The model proposes; `check_metrics` decides.
 */
import { z } from 'zod';
import type { ProposedMetric } from './metric-checks';
import { NumberFormatProposalSchema } from '../osi/number-format-proposal';
import type { StoredNumberFormat } from '../osi/number-format-value';

export const MAX_METRIC_SYNONYMS = 10;
export const MAX_EXPRESSION_LENGTH = 2000;

export const ProposedMetricSchema = z.object({
  name: z.string().min(1).max(120).describe('snake_case metric name, unique in the model'),
  expression: z
    .string()
    .min(1)
    .max(MAX_EXPRESSION_LENGTH)
    .describe('One SQL aggregate expression that the source database runs, using fully qualified dataset.field names; no FILTER clause'),
  description: z.string().max(2000).nullable().describe('What the metric measures; for a ratio, the numerator and the denominator'),
  question: z.string().min(1).max(500).describe('The business question this metric answers'),
  datasets: z.array(z.string()).describe('Names of the datasets the expression uses'),
  synonyms: z.array(z.string()).max(MAX_METRIC_SYNONYMS).describe('Other names people use for it; empty when none'),
  number_format: NumberFormatProposalSchema,
});

/** How an entry is read: an absent or wrong number format never drops the metric. */
const ReadMetricSchema = ProposedMetricSchema.extend({ number_format: z.unknown() });

export const ProposeMetricsOutputSchema = z.object({
  metrics: z.array(ProposedMetricSchema).describe('Business metrics; an empty list is a valid answer'),
});

export type ProposeMetricsOutput = z.infer<typeof ProposeMetricsOutputSchema>;

export type ProposeMetricsValidation =
  | { ok: true; metrics: ProposedMetric[]; dropped: number; truncated: number; renamed: number; numberFormatsDropped: number }
  | { ok: false; error: string };

function snake(name: string): string {
  return name
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

/**
 * Validate the answer against the schema, drop entries without a usable name,
 * expression or question (counted), make names unique snake_case (counted,
 * the old name kept on the proposal) and keep at most `max` metrics (the rest
 * counted as truncated). A kept metric takes the number format `acceptFormat`
 * accepts, none without it (NF.6). Pure.
 */
export function sanitiseProposedMetrics(
  candidate: unknown,
  max: number,
  reserved: Iterable<string> = [],
  acceptFormat?: (proposed: unknown, expression: string) => StoredNumberFormat | null,
): ProposeMetricsValidation {
  // Validate entry by entry so one bad metric does not cost the others
  const root = z.object({ metrics: z.array(z.unknown()) }).safeParse(candidate);
  if (!root.success) return { ok: false, error: 'the answer has no metrics list' };
  const taken = new Set([...reserved].map((n) => n.toLowerCase()));
  const metrics: ProposedMetric[] = [];
  let dropped = 0;
  let truncated = 0;
  let renamed = 0;
  let numberFormatsDropped = 0;
  for (const raw of root.data.metrics) {
    const parsed = ReadMetricSchema.safeParse(raw);
    if (!parsed.success || !parsed.data.expression.trim() || !parsed.data.question.trim()) {
      dropped += 1;
      continue;
    }
    if (metrics.length >= max) {
      truncated += 1;
      continue;
    }
    const m = parsed.data;
    let name = snake(m.name) || 'metric';
    if (/^[0-9]/.test(name)) name = `m_${name}`;
    const base = name;
    for (let i = 2; taken.has(name.toLowerCase()); i += 1) name = `${base}_${i}`;
    taken.add(name.toLowerCase());
    const changed = name !== m.name;
    if (changed) renamed += 1;
    const synonyms = [...new Set(m.synonyms.map((s) => s.trim()).filter((s) => s.length > 0 && s.length <= 100))].slice(0, MAX_METRIC_SYNONYMS);
    const proposedFormat = acceptFormat ? m.number_format : undefined;
    const numberFormat = proposedFormat !== null && proposedFormat !== undefined ? acceptFormat!(proposedFormat, m.expression.trim()) : null;
    if (proposedFormat !== null && proposedFormat !== undefined && !numberFormat) numberFormatsDropped += 1;
    metrics.push({
      name,
      expression: m.expression.trim(),
      description: (m.description ?? '').trim(),
      question: m.question.trim(),
      datasets: [...new Set(m.datasets.map((d) => d.trim()).filter(Boolean))],
      synonyms,
      ...(changed ? { renamedFrom: m.name.slice(0, 120) } : {}),
      ...(numberFormat ? { numberFormat } : {}),
    });
  }
  return { ok: true, metrics, dropped, truncated, renamed, numberFormatsDropped };
}
