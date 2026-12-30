/**
 * SMS.2 (#461): prompts of the suggestion calls. The facts come from code
 * (`suggestion-input.ts`): names, labels, types, descriptions, synonyms,
 * stored profile counts, at most `maxSampleValues` sample values, the names
 * of neighbouring fields, and the generation context (first, whole). The prompt is stored in
 * the call's LLM trace and never logged.
 *
 * Grounded mode keeps the describe phase's rule: a suggestion must be
 * supported by a name, a comment, the profile or the context. Creative mode
 * also asks for plausible business terms, tagged `creative`, and the reason
 * says that they are not shown by the evidence.
 */
import { contextBlock, type PromptContext } from '../context/context-block';
import type { DatasetFacts, FieldFacts, MetricFacts, RelationshipFacts, SuggestionMode, SuggestionTarget } from './suggestion-types';
import { QUERY_SOURCE_LABEL } from './suggestion-input';

function pct(share: number | null | undefined): string | undefined {
  return typeof share === 'number' ? `${Math.round(share * 1000) / 10}%` : undefined;
}

/** One JSON line of evidence for a field. Keys absent when unknown. */
export function fieldLine(f: FieldFacts): string {
  const p = f.profile;
  const line: Record<string, unknown> = {
    name: f.name,
    ...(f.label ? { label: f.label } : {}),
    ...(f.dataType ? { type: f.dataType } : {}),
    ...(f.isPrimaryKey ? { primary_key: true } : {}),
    ...(f.isTime ? { is_time: true } : {}),
    ...(f.description ? { description: f.description } : {}),
    synonyms: f.synonyms,
    ...(p && typeof p.distinctCount === 'number' ? { distinct: p.distinctCount } : {}),
    ...(p && pct(p.emptyShare) ? { empty: pct(p.emptyShare) } : {}),
    ...(p?.isUnique ? { unique: true } : {}),
    ...(p?.allEmpty ? { all_empty: true } : {}),
    ...(p?.dateFormat ? { date_format: p.dateFormat } : {}),
    ...(f.sampleValues.length > 0 ? { values: f.sampleValues } : {}),
  };
  return JSON.stringify(line);
}

function datasetBlock(d: DatasetFacts): string {
  return [
    `Name: ${d.name}`,
    d.label ? `Label: ${d.label}` : null,
    d.source ? (d.source === QUERY_SOURCE_LABEL ? `Source: ${d.source}` : `Source table: ${d.source}`) : null,
    d.description ? `Description: ${d.description}` : null,
    `Synonyms: ${d.synonyms.length > 0 ? d.synonyms.join(', ') : '(none)'}`,
    d.primaryKey.length > 0 ? `Primary key: ${d.primaryKey.join(', ')}` : null,
    typeof d.rowCountEstimate === 'number' ? `Estimated rows: ${d.rowCountEstimate}` : null,
    typeof d.sampledRows === 'number' ? `Profiled rows (sample): ${d.sampledRows}` : null,
    `Fields: ${d.fieldNames.join(', ')}`,
  ]
    .filter(Boolean)
    .join('\n');
}

function modeRules(mode: SuggestionMode, what: 'synonyms' | 'descriptions', count: number): string {
  const grounded =
    what === 'synonyms'
      ? `- Grounded suggestions ("kind": "grounded"): words or short phrases a business user would type to mean this element: common alternate business terms, the expanded form of an abbreviation (ord_dt → "order date"), domain words (net_amt → "net revenue"). Each must be supported by the name, the label, the description, the profile, the values or the user's context; the reason says which.`
      : `- Grounded alternatives ("kind": "grounded"): one or two plain sentences on what the element holds, supported by the name, the label, the profile, the values or the user's context; the reason says which. When the meaning is not known, say what is known (for example the codes it holds) and that the meaning is not documented.`;
  if (mode === 'grounded') {
    return `${grounded}\n- Give up to ${count} grounded ${what}. Do not give creative ones. Fewer is better than unsupported.`;
  }
  const creative =
    what === 'synonyms'
      ? `- Creative suggestions ("kind": "creative"): plausible business terms a user might type that the evidence does not show. The reason must say that it is a plausible term, not shown by the evidence.`
      : `- Creative alternatives ("kind": "creative"): a description that adds a plausible business meaning the evidence does not show. The reason must say that this meaning is plausible but not shown by the evidence.`;
  return `${grounded}\n${creative}\n- Give up to ${count} grounded ${what} first, then up to ${count} creative ones. Creative ones add to the grounded ones; never leave out a grounded one to give a creative one.`;
}

export interface ElementPromptParams {
  target: SuggestionTarget;
  mode: SuggestionMode;
  count: number;
  dataset: DatasetFacts;
  /** The field the suggestions are for; absent for a dataset. */
  field?: FieldFacts;
  /** Neighbouring field names of the dataset (the field itself left out). */
  neighbours: string[];
  context: PromptContext;
}

/** Prompt of one suggestion call for one dataset or field. Pure. */
export function buildElementSuggestionPrompt(p: ElementPromptParams): string {
  const forField = !!p.field;
  const subject = forField ? `the field "${p.field!.name}" of the dataset "${p.dataset.name}"` : `the dataset "${p.dataset.name}"`;
  const what = p.target === 'synonyms' ? 'synonyms' : 'descriptions';
  const existing = forField
    ? p.target === 'synonyms'
      ? `Existing synonyms (do not repeat them): ${p.field!.synonyms.length > 0 ? p.field!.synonyms.join(', ') : '(none)'}`
      : `Current description (give different alternatives): ${p.field!.description ?? '(none)'}`
    : p.target === 'synonyms'
      ? `Existing synonyms (do not repeat them): ${p.dataset.synonyms.length > 0 ? p.dataset.synonyms.join(', ') : '(none)'}`
      : `Current description (give different alternatives): ${p.dataset.description ?? '(none)'}`;

  return `${contextBlock(p.context)}You suggest ${what} for ${subject} of a semantic model. A reviewer chooses which to keep; nothing is saved without them.

## Dataset
${datasetBlock(p.dataset)}
${forField ? `\n## Field (JSON)\n"distinct" and "empty" are measured on a sample. "values" are frequent values, cut to 25 characters.\n${fieldLine(p.field!)}\n\nOther fields of the dataset: ${p.neighbours.length > 0 ? p.neighbours.join(', ') : '(none)'}\n` : ''}
${existing}

## Rules
${modeRules(p.mode, what, p.count)}
${p.target === 'synonyms' ? `- Never give the raw name itself, a synonym already listed, or a term that means one of the other fields.` : `- Each alternative is one or two plain sentences, at most 300 characters, and differs from the others.`}
- Never invent facts about the data (ranges, units, codes) that the evidence does not show, except in a creative item whose reason says so.

## Output
A JSON object: {"suggestions": [{"text", "kind" ("grounded" or "creative"), "reason" (one short sentence)}]}`;
}

const DESCRIPTION_RULE = `- Each alternative is one or two plain sentences, at most 300 characters, and differs from the others.`;
const NO_INVENTED_FACTS = `- Never invent facts about the data (ranges, units, codes) that the evidence does not show, except in a creative item whose reason says so.`;
const SUGGESTION_OUTPUT = `## Output
A JSON object: {"suggestions": [{"text", "kind" ("grounded" or "creative"), "reason" (one short sentence)}]}`;

interface JoinOrMetricPromptParams {
  target: SuggestionTarget;
  mode: SuggestionMode;
  count: number;
  context: PromptContext;
}

/** Prompt of the description suggestions of one relationship (SMA.4). Pure. */
export function buildRelationshipSuggestionPrompt(p: JoinOrMetricPromptParams & { relationship: RelationshipFacts }): string {
  const r = p.relationship;
  const end = (side: string, e: RelationshipFacts['from']) => `${side}: ${e.name}${e.label ? ` (${e.label})` : ''}${e.description ? ` - ${e.description}` : ''}`;
  const type = (t?: string) => (t ? ` (${t})` : '');
  return `${contextBlock(p.context)}You suggest descriptions for the relationship "${r.name}" of a semantic model. A reviewer chooses which to keep; nothing is saved without them.

## Relationship
${end('From', r.from)}
${end('To', r.to)}
Joined on: ${r.columns.map((c) => `${r.from.name}.${c.from}${type(c.fromType)} = ${r.to.name}.${c.to}${type(c.toType)}`).join(' and ')}
${r.cardinality ? `Cardinality: ${r.cardinality}\n` : ''}
Current description (give different alternatives): ${r.description ?? '(none)'}

## Rules
${modeRules(p.mode, 'descriptions', p.count)}
- Say in business words how a row of ${r.from.name} relates to a row of ${r.to.name} (for example "Each return belongs to one order."), and when to use the join if the evidence shows it.
${DESCRIPTION_RULE}
${NO_INVENTED_FACTS}

${SUGGESTION_OUTPUT}`;
}

/** Prompt of the description or synonym suggestions of one metric (SMA.4). Pure. */
export function buildMetricSuggestionPrompt(p: JoinOrMetricPromptParams & { metric: MetricFacts }): string {
  const m = p.metric;
  const what = p.target === 'synonyms' ? 'synonyms' : 'descriptions';
  return `${contextBlock(p.context)}You suggest ${what} for the metric "${m.name}" of a semantic model. A reviewer chooses which to keep; nothing is saved without them.

## Metric
Name: ${m.name}
${m.label ? `Display name: ${m.label}\n` : ''}Formula: ${m.expression || '(none)'}
${m.question ? `Business question: ${m.question}\n` : ''}${p.target === 'synonyms' && m.description ? `Description: ${m.description}\n` : ''}
${
  p.target === 'synonyms'
    ? `Existing synonyms (do not repeat them): ${m.synonyms.length > 0 ? m.synonyms.join(', ') : '(none)'}`
    : `Current description (give different alternatives): ${m.description ?? '(none)'}`
}

## Rules
${modeRules(p.mode, what, p.count)}
${
  p.target === 'synonyms'
    ? `- Never give the raw name itself, a synonym already listed, or a term that means another measure than the formula computes.`
    : `- Say what the formula measures; for a ratio, state the numerator and the denominator.\n${DESCRIPTION_RULE}`
}
${NO_INVENTED_FACTS}

${SUGGESTION_OUTPUT}`;
}

export interface BulkSynonymPromptParams {
  mode: SuggestionMode;
  /** Per field. */
  count: number;
  dataset: DatasetFacts;
  fields: FieldFacts[];
  context: PromptContext;
}

/** Prompt of one bulk synonym call over several fields of one dataset (SMS.4). Pure. */
export function buildBulkSynonymPrompt(p: BulkSynonymPromptParams): string {
  return `${contextBlock(p.context)}You suggest synonyms for several fields of the dataset "${p.dataset.name}" of a semantic model. A reviewer chooses which to keep; nothing is saved without them.

## Dataset
${datasetBlock(p.dataset)}

## Fields to suggest for (one JSON object per line)
"distinct" and "empty" are measured on a sample. "values" are frequent values, cut to 25 characters. "synonyms" are the existing ones: do not repeat them.
${p.fields.map(fieldLine).join('\n')}

## Rules
${modeRules(p.mode, 'synonyms', p.count)}
- The count is per field.
- Never give a field's raw name itself, a synonym it already has, or a term that means another field of the dataset.
- Return exactly one entry in "fields" for each field listed above, with "name" exactly as given; an empty list when nothing is supported.

## Output
A JSON object: {"fields": [{"name", "suggestions": [{"text", "kind" ("grounded" or "creative"), "reason" (one short sentence)}]}]}`;
}
