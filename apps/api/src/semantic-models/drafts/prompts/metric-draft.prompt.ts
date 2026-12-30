/**
 * The metric draft reuses the metrics prompt of generation as it is
 * (`buildProposeMetricsPrompt`), asking for one metric. What the person wants
 * goes in the prompt's "Business context from the user" block; the generation
 * context stays first. Pure.
 */
import type { PromptContext } from '../../context/context-block';
import {
  buildProposeMetricsPrompt,
  type MetricPromptDataset,
  type MetricPromptRelationship,
} from '../../agent/prompts/propose-metrics-prompt';
import type { DraftMode } from '../draft-types';

/** What the form holds now; empty members are left out. */
export interface MetricFormState {
  name: string;
  label: string;
  expression: string;
  description: string;
  question: string;
  synonyms: string[];
}

export interface MetricDraftPromptParams {
  modelName: string;
  engine: string | null;
  datasets: MetricPromptDataset[];
  relationships: MetricPromptRelationship[];
  mode: DraftMode;
  context: PromptContext;
  request: string;
  /** Dataset the person chose. */
  dataset: string | null;
  form: MetricFormState;
}

function formLines(f: MetricFormState): string {
  const lines = [
    f.name && `- name: ${f.name}`,
    f.label && `- label: ${f.label}`,
    f.expression && `- expression: ${f.expression}`,
    f.description && `- description: ${f.description}`,
    f.question && `- question: ${f.question}`,
    f.synonyms.length > 0 && `- synonyms: ${f.synonyms.join(', ')}`,
  ].filter(Boolean);
  return lines.length > 0 ? `The metric as it stands in the editor:\n${lines.join('\n')}` : '';
}

export function buildMetricDraftPrompt(p: MetricDraftPromptParams): string {
  const instructions = [
    p.request
      ? `A person asks for one metric: ${p.request}`
      : 'A person asks for a better version of the metric below: keep what it measures, and improve its texts and its formula where they are unclear or wrong.',
    formLines(p.form),
    p.dataset ? `Base the metric on the dataset ${p.dataset}; use another one only when the measure needs it.` : '',
    'Propose exactly the measure that is asked for, as one metric. A plain single-column aggregate is allowed when that is what is asked for. When the datasets above do not hold the data for it, return zero metrics; never propose a different measure in its place.',
    'Also give "label": a short display name in plain words, for example "Return rate" for return_rate.',
    p.mode === 'creative' ? 'Plausible business terms are welcome as synonyms.' : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  return buildProposeMetricsPrompt({
    modelName: p.modelName,
    datasets: p.datasets,
    relationships: p.relationships,
    maxMetrics: 1,
    context: p.context,
    instructions,
    engine: p.engine,
  });
}
