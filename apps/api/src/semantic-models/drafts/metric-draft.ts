/**
 * SMA.4 (#622): the metric draft. The model proposes one metric; code checks
 * that its formula parses and that every column it names exists, and gives it
 * a free name. The other checks and the dry run belong to `elements/check`.
 * Pure: no database, no logging.
 */
import { z } from 'zod';
import { humanizeName } from '../agent/describe/describe-output';
import { checkMetricStatic, columnTextsOf, metricFragment } from '../agent/metrics/metric-checks';
import { acceptProposedFormat } from '../agent/osi/number-format-proposal';
import { NUMBER_FORMAT_VALUE } from '../agent/osi/number-format-value';
import { portableMetricExpression } from '../agent/metrics/portable-expression';
import { ProposedMetricSchema, sanitiseProposedMetrics } from '../agent/metrics/propose-metrics-output';
import { knectaValue, setKnectaValues } from '../agent/osi/knecta-extensions';
import { metricPromptDatasets } from '../agent/nodes/propose-metrics';
import type { MetricPromptDataset, MetricPromptRelationship } from '../agent/prompts/propose-metrics-prompt';
import { metricContext } from '../elements/element-document';
import { metricCheckContext, storedFormula } from '../elements/metric-recheck';
import { synonymsOf } from '../suggestions/suggestion-input';
import { clone, fitDatasets, freeName, isObj, mergeSynonyms, setAiContext, text } from './draft-document';
import { DROP_REASONS, type Draft, type Dropped, type Fragment } from './draft-types';
import type { MetricFormState } from './prompts/metric-draft.prompt';

/** The answer of generation plus a display name, which generation does not ask for. */
export const DraftMetricsOutputSchema = z.object({
  metrics: z
    .array(ProposedMetricSchema.extend({ label: z.string().max(200).nullable().describe('Short display name in plain words') }))
    .describe('The metric that was asked for; an empty list when the data does not hold it'),
});

/** What the editor holds now, as the prompt reads it. */
export function metricFormState(fragment: Fragment | null, databaseType: string | null): MetricFormState {
  const f = fragment ?? {};
  return {
    name: text(f.name),
    label: text(knectaValue(f, 'label')),
    expression: storedFormula(f, databaseType),
    description: text(f.description),
    question: metricContext(f).question ?? '',
    synonyms: synonymsOf(f),
  };
}

/**
 * The datasets and joins the prompt receives, by source column name, because
 * a formula runs as it is written. A chosen dataset narrows them to itself
 * and the datasets joined to it. When they do not all fit, the ones the
 * request names come first.
 */
export function metricPromptScope(
  doc: unknown,
  opts: {
    dataset: string | null;
    request: string;
    budget: number;
    /** The connection of a dataset and its engine, in a model with several sources. */
    connectionOf?: (dataset: unknown) => string | undefined;
  },
): { datasets: MetricPromptDataset[]; relationships: MetricPromptRelationship[]; omitted: string[] } {
  const ctx = metricCheckContext(doc);
  const near = opts.dataset
    ? new Set([opts.dataset, ...ctx.relationships.flatMap((r) => (r.from === opts.dataset ? [r.to] : r.to === opts.dataset ? [r.from] : []))])
    : null;
  const all = metricPromptDatasets(ctx.datasets.filter((d) => !near || near.has(d.name)), ctx.relationships, [], opts.connectionOf);
  const words = new Set(opts.request.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
  const wordsIn = (...texts: Array<string | undefined>) => {
    const parts = texts.join(' ').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
    return parts.filter((p) => [...words].some((w) => p.startsWith(w) || w.startsWith(p))).length;
  };
  const score = (d: MetricPromptDataset) => 10 * wordsIn(d.name, d.label) + d.fields.reduce((n, f) => n + wordsIn(f.name.replace(/_/g, ' '), f.label), 0);
  const { included, omitted } = fitDatasets(
    all,
    (d) => JSON.stringify(d),
    new Set(opts.dataset ? [opts.dataset] : []),
    score,
    opts.budget,
  );
  const names = new Set(included.map((d) => d.name));
  return {
    datasets: included,
    relationships: ctx.relationships
      .filter((r) => names.has(r.from) && names.has(r.to))
      .map((r) => ({ from: r.from, to: r.to, fromColumns: r.from_columns, toColumns: r.to_columns })),
    omitted: omitted.map((d) => d.name),
  };
}

export interface MetricDraftContext {
  doc: unknown;
  /** The form state; its name and other keys are kept. */
  form: Fragment | null;
  /** Names other metrics have, in the document or the review list. */
  takenNames: string[];
  /** The dataset the metric is declared on, when it is. */
  declaredOn?: string;
  /** The generation context of the call and what the person asked: what may state a currency. */
  context?: string;
}

/** The checked draft of one answer (at most one); null when the answer cannot be read. */
export function finalizeMetricDraft(candidate: unknown, ctx: MetricDraftContext): { drafts: Draft[]; dropped: Dropped[] } | null {
  const root = z.object({ metrics: z.array(z.unknown()) }).safeParse(candidate);
  if (!root.success) return null;
  if (root.data.metrics.length === 0) return { drafts: [], dropped: [{ what: 'metric', reason: DROP_REASONS.noMetric }] };

  const dropped: Dropped[] = [];
  for (const raw of root.data.metrics) {
    const columns = metricCheckContext(ctx.doc, ctx.declaredOn);
    const answer = sanitiseProposedMetrics({ metrics: [raw] }, 1, [], (format, expression) =>
      acceptProposedFormat(format, { context: ctx.context ?? '', texts: columnTextsOf(expression, columns), numeric: true }),
    );
    const proposed = answer.ok ? answer.metrics[0] : undefined;
    if (!proposed) {
      dropped.push({ what: 'metric', reason: DROP_REASONS.unreadable });
      continue;
    }
    const metric = { ...proposed, expression: portableMetricExpression(proposed.expression) };
    const { evidence } = checkMetricStatic(metric, columns);
    if (evidence.checks.parses !== 'passed') {
      dropped.push({ what: metric.name, reason: DROP_REASONS.formulaUnreadable });
      continue;
    }
    if (evidence.checks.columns_exist !== 'passed') {
      dropped.push(...(evidence.missingColumns ?? [metric.name]).map((what) => ({ what, reason: DROP_REASONS.unknownColumn })));
      continue;
    }

    const own = ctx.form ? clone(ctx.form) : {};
    const name = freeName(text(own.name) || metric.name, ctx.takenNames);
    const drafted = metricFragment({ ...metric, name, synonyms: [], numberFormat: undefined }) as unknown as Fragment;
    const fragment: Fragment = { ...own, name, expression: drafted.expression, ...(drafted.description ? { description: drafted.description } : {}) };
    const examples: unknown[] = isObj(own.ai_context) && Array.isArray(own.ai_context.examples) ? own.ai_context.examples : [];
    setAiContext(fragment, {
      synonyms: mergeSynonyms(own, metric.synonyms, name),
      // The first example is the business question
      examples: [metric.question, ...examples.slice(1).filter((e) => e !== metric.question)],
    });
    const label = isObj(raw) ? text(raw.label).slice(0, 200) : '';
    setKnectaValues(fragment, { label: label || text(knectaValue(own, 'label')) || humanizeName(name) });
    // A format the person's metric states is never replaced
    if (metric.numberFormat && knectaValue(own, NUMBER_FORMAT_VALUE) === undefined) {
      setKnectaValues(fragment, { [NUMBER_FORMAT_VALUE]: metric.numberFormat });
    }
    return { drafts: [{ fragment, reason: `Uses ${evidence.datasetsUsed.join(', ') || 'no dataset'}. Not checked on the data yet.` }], dropped };
  }
  return { drafts: [], dropped };
}
