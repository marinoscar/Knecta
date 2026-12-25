/**
 * Information route (DA3.6, issue #173; epic #166).
 *
 * A question about the data itself ("What does net revenue mean?", "Which
 * datasets hold customer data?", "How are orders linked to stores?") is
 * answered from the context pack's definitions, in words, without SQL: no
 * Executor, no Verifier, no warehouse call. The Explainer writes the answer in
 * one streamed call from a prompt built here, in code, from the pack only.
 *
 * Pure: no LLM call, no I/O. No LLM call navigates the ontology: the model is
 * handed what grounding already retrieved and writes prose.
 *
 * Idea ported from NVIDIA Auto Ontology (Apache-2.0, NVIDIA/auto-ontology
 * commit 6fd52f0): `retrieve(purpose="information")` shows each term with its
 * description, synonyms and definition, and the answer is submitted without
 * SQL. Reimplemented here over the context pack; no code copied.
 */
import * as yaml from 'js-yaml';
import type {
  ContextPack,
  ContextPackConcept,
  ContextPackConceptRelationship,
  ContextPackDataset,
  ContextPackMetric,
} from '../../../ontologies/grounding/grounding.types';
import type { TopologyEdge } from '../../../ontologies/join-paths/join-path-resolver';
import type { CannotAnswerArtifact, DataLineage } from '../types';
import { noMatchingDataArtifact } from './concept-coverage';
import { queryDatasetFields } from './dataset-queries';

/** Trace purpose of the Explainer's information call. */
export const INFORMATION_NARRATIVE = 'information_narrative';

/** Caveat of every information answer (`metadata.caveats`). */
export const INFORMATION_CAVEAT = "Answered from the ontology's definitions; no data was queried.";

/** Other field names listed per dataset (names only), at most. */
export const MAX_OTHER_FIELD_NAMES = 40;

/** Metrics of the pack that did not match the question, listed by name and description, at most. */
export const MAX_OTHER_METRICS = 10;

/** Stored values listed per field, at most (the pack holds at most 30). */
export const MAX_FIELD_VALUES = 30;

// ─── The pack as definitions ───

export interface InformationField {
  name: string;
  label: string | null;
  description: string | null;
  synonyms: string[];
}

export interface InformationDataset {
  name: string;
  source: string;
  /** `"query"`: the dataset is read through a query, which is never shown (#674). */
  sourceKind?: 'query';
  sourceTables?: string[];
  description: string;
  label: string | null;
  synonyms: string[];
  role: ContextPackDataset['role'];
  /** Fields of the dataset that matched the question, with their YAML definitions. */
  matchedFields: InformationField[];
  /** The dataset's other field names (names only, at most `MAX_OTHER_FIELD_NAMES`). */
  otherFields: string[];
  otherFieldsTruncated: boolean;
}

interface YamlNode {
  name?: unknown;
  label?: unknown;
  description?: unknown;
  ai_context?: unknown;
  fields?: unknown;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

function synonymsOf(aiContext: unknown): string[] {
  if (!aiContext || typeof aiContext !== 'object') return [];
  const s = (aiContext as { synonyms?: unknown }).synonyms;
  return Array.isArray(s) ? s.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
}

function parseYaml(text: string): YamlNode | null {
  try {
    const doc = yaml.load(text || '');
    return doc && typeof doc === 'object' ? (doc as YamlNode) : null;
  } catch {
    // Unparseable YAML: the dataset is still described by name, description and matched field names
    return null;
  }
}

/** A dataset of the pack with its matched fields' definitions taken from its YAML. */
export function describeDataset(ds: ContextPackDataset): InformationDataset {
  const doc = parseYaml(ds.yaml);
  const yamlFields = Array.isArray(doc?.fields) ? (doc!.fields as YamlNode[]).filter((f) => f && typeof f === 'object') : [];
  const byName = new Map<string, YamlNode>();
  for (const f of yamlFields) {
    const n = str(f.name);
    if (n && !byName.has(n)) byName.set(n, f);
  }
  const matched = [...new Set(ds.matchedFields ?? [])];
  const matchedFields: InformationField[] = matched.map((name) => {
    const f = byName.get(name);
    return {
      name,
      label: str(f?.label),
      description: str(f?.description),
      synonyms: synonymsOf(f?.ai_context),
    };
  });
  const matchedSet = new Set(matched);
  const others = [...byName.keys()].filter((n) => !matchedSet.has(n));
  return {
    name: ds.name,
    source: ds.source,
    ...queryDatasetFields(ds),
    description: ds.description ?? '',
    label: str(doc?.label),
    synonyms: synonymsOf(doc?.ai_context),
    role: ds.role,
    matchedFields,
    otherFields: others.slice(0, MAX_OTHER_FIELD_NAMES),
    otherFieldsTruncated: others.length > MAX_OTHER_FIELD_NAMES,
  };
}

/** The datasets an information answer describes: every pack dataset, candidates first. */
export function describedDatasets(pack: ContextPack | null | undefined): ContextPackDataset[] {
  const datasets = [...(pack?.datasets ?? [])];
  return datasets.sort((a, b) => (a.role === b.role ? 0 : a.role === 'candidate' ? -1 : 1));
}

/** Declared relationships whose two ends are described datasets (pack relationships first, then join tree edges). */
export function describedRelationships(pack: ContextPack | null | undefined): TopologyEdge[] {
  const names = new Set((pack?.datasets ?? []).map((d) => d.name));
  const out = new Map<string, TopologyEdge>();
  const add = (e: TopologyEdge | undefined) => {
    if (!e || !names.has(e.fromDataset) || !names.has(e.toDataset)) return;
    const key = `${e.relationshipName}|${e.fromDataset}|${e.toDataset}`;
    if (!out.has(key)) out.set(key, e);
  };
  for (const e of pack?.relationships ?? []) add(e);
  for (const e of pack?.joins?.tree?.edges ?? []) add(e);
  for (const t of pack?.joins?.alternatives ?? []) for (const e of t.edges ?? []) add(e);
  return [...out.values()];
}

/**
 * True when the pack holds nothing an information answer could describe:
 * no dataset, no metric and no business concept or relationship (BO.13).
 * Then the `no_matching_data` refusal answers.
 */
export function informationPackIsEmpty(pack: ContextPack | null | undefined): boolean {
  return (
    (pack?.datasets?.length ?? 0) === 0 &&
    (pack?.metrics?.length ?? 0) === 0 &&
    (pack?.concepts?.length ?? 0) === 0 &&
    (pack?.conceptRelationships?.length ?? 0) === 0
  );
}

/** The `no_matching_data` artifact of an information question whose pack is empty (DA3.1's refusal). */
export function informationNoMatchingData(pack: ContextPack | null | undefined): CannotAnswerArtifact {
  return noMatchingDataArtifact({ covered: [], missing: [], unresolved: [], reclassified: [], ignored: 0 }, pack);
}

/** Lineage of an information answer: the datasets described and the relationships among them; no rows. */
export function informationLineage(pack: ContextPack | null | undefined): DataLineage {
  return {
    datasets: describedDatasets(pack).map((d) => d.name),
    joins: describedRelationships(pack).map((e) => ({
      from: e.fromDataset,
      to: e.toDataset,
      on: `${e.fromColumns.join(', ')} = ${e.toColumns.join(', ')}`,
    })),
    timeWindow: null,
    filters: [],
    grain: '',
    rowCount: null,
  };
}

// ─── Prompt ───

const oneLine = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim();

function fieldLine(f: InformationField): string {
  const parts = [`\`${f.name}\``];
  if (f.label && f.label !== f.name) parts.push(`(${oneLine(f.label)})`);
  let line = `- ${parts.join(' ')}`;
  if (f.description) line += `: ${oneLine(f.description)}`;
  if (f.synonyms.length) line += ` Synonyms: ${f.synonyms.map(oneLine).join(', ')}.`;
  return line;
}

function datasetSection(d: InformationDataset): string {
  const lines = [`### ${d.name}${d.label && d.label !== d.name ? ` (${oneLine(d.label)})` : ''}`];
  lines.push(`${d.sourceKind === 'query' ? 'Built from a query in the semantic model' : `Table: \`${d.source}\``}${d.role === 'bridge' ? ' (included to connect the datasets above)' : ''}`);
  if (d.description) lines.push(oneLine(d.description));
  if (d.synonyms.length) lines.push(`Synonyms: ${d.synonyms.map(oneLine).join(', ')}`);
  if (d.matchedFields.length) lines.push('Fields that match the question:', ...d.matchedFields.map(fieldLine));
  if (d.otherFields.length) {
    lines.push(`Other fields: ${d.otherFields.join(', ')}${d.otherFieldsTruncated ? ' (and more)' : ''}`);
  }
  return lines.join('\n');
}

function metricLine(m: ContextPackMetric, withExpression: boolean): string {
  let line = `- **${m.name}**`;
  if (m.description) line += `: ${oneLine(m.description)}`;
  if (withExpression && m.expression) line += `\n  Expression: \`${oneLine(m.expression)}\``;
  if (m.synonyms?.length) line += `\n  Synonyms: ${m.synonyms.map(oneLine).join(', ')}`;
  if (withExpression && m.aiContext) line += `\n  Notes: ${oneLine(m.aiContext)}`;
  return line;
}

function relationshipLine(e: TopologyEdge): string {
  const on = e.fromColumns.map((c, i) => `${e.fromDataset}.${c} = ${e.toDataset}.${e.toColumns[i] ?? '?'}`).join(' AND ');
  return `- **${e.relationshipName}**: ${e.fromDataset} (many) → ${e.toDataset} (one), on ${on}${e.aiContext ? `. ${oneLine(e.aiContext)}` : ''}`;
}

function joinStatusLine(pack: ContextPack): string {
  const joins = pack.joins;
  if (!joins) return '';
  if (joins.status === 'not_connected' && joins.disconnected?.length) {
    return `\nNo declared path connects: ${joins.disconnected.map(([a, b]) => `${a} and ${b}`).join('; ')}.`;
  }
  if (joins.status === 'ambiguous') return '\nSome datasets can be connected in more than one way (see the relationships above).';
  return '';
}

/** Label of everything quoted from the business layer (BO.13). */
export const BUSINESS_MODEL_SOURCE = 'business model';
/** Label of dataset, field, metric and relationship definitions of the semantic model. */
export const SEMANTIC_MODEL_SOURCE = 'semantic model';

function conceptEntry(c: ContextPackConcept): string {
  const title = c.displayName && c.displayName !== c.name ? `${oneLine(c.displayName)} (\`${c.name}\`)` : `\`${c.name}\``;
  const lines = [`### ${title}`, `Source: ${BUSINESS_MODEL_SOURCE}, concept ${c.name}`];
  lines.push(`Definition: ${c.description ? oneLine(c.description) : 'No definition recorded.'}${c.descriptionTrimmed ? ' (shortened)' : ''}`);
  if (c.synonyms.length) lines.push(`Synonyms: ${c.synonyms.map(oneLine).join(', ')}`);
  if (c.rules?.length) lines.push(`Rules (source: ${BUSINESS_MODEL_SOURCE}): ${c.rules.map(oneLine).join('; ')}`);
  lines.push(
    c.status === 'none' || c.mapsTo.length === 0
      ? 'Data: no data is mapped to this concept yet.'
      : `Data: mapped to ${c.mapsTo.join(', ')}${c.status && c.status !== 'mapped' ? ` (mapping ${c.status})` : ''}.`,
  );
  return lines.join('\n');
}

function conceptRelationshipLines(r: ContextPackConceptRelationship): string[] {
  return r.sentences.map((s) => `- ${oneLine(s)} (source: ${BUSINESS_MODEL_SOURCE}, relationship ${r.key})`);
}

/**
 * The business definitions section (BO.13): matched concepts with their
 * definition, synonyms, rules and data status, and matched relationships as
 * sentences, each labelled with its source. Empty when the pack has none.
 */
export function buildBusinessDefinitionsSection(pack: ContextPack | null | undefined): string {
  const concepts = pack?.concepts ?? [];
  const relationships = pack?.conceptRelationships ?? [];
  if (concepts.length === 0 && relationships.length === 0) return '';
  const parts = ['## Business definitions (source: business model)'];
  if (concepts.length) parts.push(concepts.map(conceptEntry).join('\n\n'));
  if (relationships.length) parts.push(`Business relationships (meaning only, not joins):\n${relationships.flatMap(conceptRelationshipLines).join('\n')}`);
  return parts.join('\n\n');
}

export interface InformationPromptInput {
  userQuestion: string;
  pack: ContextPack | null | undefined;
  conversationContext?: string;
}

/**
 * The Explainer's prompt for an information answer, built in code from the
 * context pack only: datasets (description, synonyms, matched fields with
 * their YAML descriptions and synonyms), metrics (matched ones with their
 * expression), the declared relationships among the datasets, the model
 * context, and the small stored value lists the pack already carries.
 */
export function buildInformationPrompt(input: InformationPromptInput): string {
  const pack = input.pack;
  const datasets = describedDatasets(pack).map(describeDataset);
  const names = new Set(datasets.map((d) => d.name));
  const metrics = pack?.metrics ?? [];
  const matchedMetrics = metrics.filter((m) => m.matched);
  const otherMetrics = metrics.filter((m) => !m.matched).slice(0, MAX_OTHER_METRICS);
  const relationships = describedRelationships(pack);
  const fieldValues = (pack?.fieldValues ?? []).filter((f) => names.has(f.dataset) && f.values.length > 0);

  const sections: string[] = [];
  sections.push(`## Model\n${pack?.modelContext ? oneLine(pack.modelContext) : 'No model description.'}`);
  sections.push(
    `## Datasets\n${datasets.length ? datasets.map(datasetSection).join('\n\n') : 'No dataset matched the question.'}`,
  );
  const metricLines = [
    ...matchedMetrics.map((m) => metricLine(m, true)),
    ...otherMetrics.map((m) => metricLine(m, false)),
  ];
  sections.push(`## Metrics\n${metricLines.length ? metricLines.join('\n') : 'No metric matched the question.'}`);
  sections.push(
    `## Relationships among these datasets\n${relationships.length ? relationships.map(relationshipLine).join('\n') : 'None declared among these datasets.'}${pack ? joinStatusLine(pack) : ''}`,
  );
  // Business definitions (BO.13): from the concepts grounding put in the pack (none without a business layer)
  const business = buildBusinessDefinitionsSection(pack);
  if (business) sections.push(business);
  if (fieldValues.length) {
    sections.push(
      '## Stored values of small fields\n' +
        fieldValues
          .map((f) => `- ${f.dataset}.${f.field}: ${f.values.slice(0, MAX_FIELD_VALUES).map((v) => JSON.stringify(v)).join(', ')}`)
          .join('\n'),
    );
  }

  return `You answer questions about what a dataset collection contains, what its terms and metrics mean, and how its datasets relate. You answer ONLY from the ontology definitions below. No data was queried and none will be.

## User's Question
${input.userQuestion}

# Ontology definitions (the only source for your answer)

${sections.join('\n\n')}

## Instructions

1. Answer the question directly, in words, from the definitions above: name the datasets, fields and metrics you rely on, with their descriptions. For a metric, give its description and its expression as defined. For how datasets relate, name the declared relationships and the columns they join on.
2. If nothing above is relevant to the question, say plainly that the ontology has no definition for it, and name the closest datasets listed above. Never invent a dataset, a field, a metric, a relationship or a definition.
3. Do not state numbers, counts, totals, dates or other values from the warehouse: no data was queried. The only stored values you may mention are those listed under "Stored values of small fields".
4. Do not write a SQL query. You may quote a metric's expression as defined.
5. Do not use general knowledge to define a term the ontology defines differently; the ontology's definition wins.
6. End with one short sentence saying the answer comes from the ontology's definitions and no data was queried.
7. Be concise. Use a short list or table when it helps.${
    business
      ? `
8. Say where each definition comes from: a concept's definition, rules and relationship sentences come from the ${BUSINESS_MODEL_SOURCE} (for example "In the business model, ..."); dataset, field and metric descriptions come from the ${SEMANTIC_MODEL_SOURCE}. When a concept has no data mapped yet, say so.`
      : ''
  }

## Previous Conversation
${input.conversationContext || 'This is the start of the conversation.'}`;
}
