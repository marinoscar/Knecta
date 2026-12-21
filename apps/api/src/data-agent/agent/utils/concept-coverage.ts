/**
 * Concept coverage (DA3.1, issue #168; absorbs #146).
 *
 * The Router and the Planner label the business concepts a question needs
 * (`requiredConcepts`) against the context pack they were given. This module
 * decides, in code, whether the ontology holds each concept. A measure or an
 * entity that nothing in the pack covers makes the question unanswerable: the
 * agent says the data does not exist and names the missing concept, before any
 * SQL is written and without asking a clarifying question.
 *
 * Pure: no LLM call, no I/O. The model only labels concepts; it never decides
 * coverage and never navigates the ontology.
 *
 * Idea ported from NVIDIA Auto Ontology (Apache-2.0, NVIDIA/auto-ontology
 * commit 6fd52f0): a term lookup that finds no term means the data does not
 * hold the concept. Reimplemented here over the context pack; no code copied.
 */
import * as yaml from 'js-yaml';
import type { ContextPack, ContextPackDataset } from '../../../ontologies/grounding/grounding.types';
import { normalizeText, questionTerms, tokenize } from '../../../ontologies/grounding/lexical';
import type { CannotAnswerArtifact, ConceptCoverageInfo, RequiredConcept, RequiredConceptKind } from '../types';

/** Reason code of a question whose measure or entity has no ontology term. */
export const NO_MATCHING_DATA = 'no_matching_data';

/** Related datasets the refusal lists, at most. */
export const MAX_RELATED_DATASETS = 5;

/** Concept kinds whose absence makes a question unanswerable. */
export const BLOCKING_CONCEPT_KINDS: ReadonlySet<RequiredConceptKind> = new Set(['measure', 'entity']);

const CONCEPT_KINDS: ReadonlySet<string> = new Set(['measure', 'entity', 'attribute', 'filter_value']);

/** Longest phrase kept (characters); longer ones are cut. */
const MAX_PHRASE_LENGTH = 120;

/** Words too common in column names to identify an object on their own. */
const GENERIC_WORDS = new Set(['id', 'name', 'code', 'key', 'type', 'num', 'value', 'flag', 'desc', 'description', 'date']);

/** How a covered concept was covered. */
export type ConceptCoverageSource = 'mapped' | 'term' | 'lexical_hit' | 'value_match';

export interface CoveredConcept extends RequiredConcept {
  coveredBy: ConceptCoverageSource;
  /** The pack object that covers it (dataset, `dataset.field`, metric, or `dataset.field` of a value match). */
  object: string;
}

export interface ConceptCoverageResult {
  covered: CoveredConcept[];
  /** Uncovered measures and entities: any one makes the question unanswerable. */
  missing: RequiredConcept[];
  /** Uncovered attributes and filter values: a plan ambiguity, not a refusal. */
  unresolved: RequiredConcept[];
  /** Concepts dropped as malformed or not taken from the question. */
  ignored: number;
}

// ─── The pack as a lookup ───

interface PackObject {
  /** Canonical name: dataset, `dataset.field` or metric name. */
  key: string;
  /** Name, label and synonyms. */
  terms: string[];
}

interface PackIndex {
  /** Lower-cased names (dataset, source, `dataset.field`, `source.field`, metric) → canonical key. */
  names: Map<string, string>;
  /** Bare field name → `dataset.field` (first dataset wins). */
  bareFields: Map<string, string>;
  objects: PackObject[];
}

interface YamlField {
  name?: unknown;
  label?: unknown;
  ai_context?: unknown;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0) : [];
}

function synonymsOf(aiContext: unknown): string[] {
  if (!aiContext || typeof aiContext !== 'object') return [];
  return strings((aiContext as { synonyms?: unknown }).synonyms);
}

/** Dataset label, synonyms and fields from its YAML (trimmed YAML keeps the relevant fields). */
function parseDatasetYaml(ds: ContextPackDataset): { label?: string; synonyms: string[]; fields: YamlField[] } {
  try {
    const doc = yaml.load(ds.yaml || '') as Record<string, unknown> | null;
    if (!doc || typeof doc !== 'object') return { synonyms: [], fields: [] };
    return {
      label: typeof doc.label === 'string' ? doc.label : undefined,
      synonyms: synonymsOf(doc.ai_context),
      fields: Array.isArray(doc.fields) ? (doc.fields as YamlField[]).filter((f) => f && typeof f === 'object') : [],
    };
  } catch {
    // Unparseable YAML: the dataset still counts by name and matched fields
    return { synonyms: [], fields: [] };
  }
}

function buildPackIndex(pack: ContextPack): PackIndex {
  const names = new Map<string, string>();
  const bareFields = new Map<string, string>();
  const objects: PackObject[] = [];
  const addName = (name: string | undefined, key: string) => {
    if (name && name.trim()) {
      const k = name.trim().toLowerCase();
      if (!names.has(k)) names.set(k, key);
    }
  };
  const addField = (ds: ContextPackDataset, field: string, terms: string[]) => {
    const key = `${ds.name}.${field}`;
    addName(key, key);
    if (ds.source) addName(`${ds.source}.${field}`, key);
    if (!bareFields.has(field.toLowerCase())) bareFields.set(field.toLowerCase(), key);
    objects.push({ key, terms: [field, ...terms] });
  };

  for (const ds of pack.datasets ?? []) {
    addName(ds.name, ds.name);
    addName(ds.source, ds.name);
    const parsed = parseDatasetYaml(ds);
    objects.push({ key: ds.name, terms: [ds.name, ...(parsed.label ? [parsed.label] : []), ...parsed.synonyms] });
    const seen = new Set<string>();
    for (const f of parsed.fields) {
      if (typeof f.name !== 'string' || !f.name.trim()) continue;
      seen.add(f.name);
      addField(ds, f.name, [...(typeof f.label === 'string' ? [f.label] : []), ...synonymsOf(f.ai_context)]);
    }
    for (const f of ds.matchedFields ?? []) {
      if (!seen.has(f)) addField(ds, f, []);
    }
  }
  for (const m of pack.metrics ?? []) {
    addName(m.name, m.name);
    objects.push({ key: m.name, terms: [m.name, ...(m.synonyms ?? [])] });
  }
  return { names, bareFields, objects };
}

// ─── Matching ───

/** Content tokens of a text: stemmed, stop words and one-letter tokens removed. */
function contentTokens(text: string): string[] {
  return [...questionTerms(text).tokens];
}

/**
 * True when a concept phrase names a term: the phrase's content words equal
 * the term's, or are all in the term (a phrase "satisfaction" names a field
 * "satisfaction score"). A phrase of generic words alone ("name", "id") names
 * nothing. A term that only shares some words with the phrase does not match:
 * "employee salary" is not covered by "employee".
 */
export function phraseMatchesTerm(phrase: string, term: string): boolean {
  const p = contentTokens(phrase);
  if (p.length === 0 || p.every((t) => GENERIC_WORDS.has(t))) return false;
  const t = new Set(contentTokens(term));
  if (t.size === 0) return false;
  return p.every((w) => t.has(w));
}

/** Resolve a model's `mappedTo` to a pack object; null when it names nothing in the pack. */
function resolveMappedTo(mappedTo: string | null | undefined, index: PackIndex): string | null {
  if (typeof mappedTo !== 'string' || !mappedTo.trim()) return null;
  const raw = mappedTo.trim().replace(/[`"]/g, '').toLowerCase();
  return index.names.get(raw) ?? index.bareFields.get(raw) ?? null;
}

function matchValue(concept: RequiredConcept, pack: ContextPack): string | null {
  const phrase = normalizeText(concept.phrase);
  if (!phrase) return null;
  for (const m of pack.valueMatches ?? []) {
    const p = normalizeText(m.phrase);
    const v = normalizeText(m.value);
    if ((p && (phrase.includes(p) || p.includes(phrase))) || (v && (phrase.includes(v) || v.includes(phrase)))) {
      return `${m.dataset}.${m.field}`;
    }
  }
  return null;
}

/** Normalise the model's concepts: known kinds, trimmed phrases, no duplicates. */
export function normalizeRequiredConcepts(raw: unknown): { concepts: RequiredConcept[]; ignored: number } {
  if (!Array.isArray(raw)) return { concepts: [], ignored: 0 };
  const concepts: RequiredConcept[] = [];
  const seen = new Set<string>();
  let ignored = 0;
  for (const item of raw) {
    const c = item as Partial<RequiredConcept> | null;
    const phrase = typeof c?.phrase === 'string' ? c.phrase.trim().slice(0, MAX_PHRASE_LENGTH) : '';
    if (!phrase || typeof c?.kind !== 'string' || !CONCEPT_KINDS.has(c.kind)) {
      ignored++;
      continue;
    }
    const key = `${c.kind}:${normalizeText(phrase)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    concepts.push({
      phrase,
      kind: c.kind as RequiredConceptKind,
      mappedTo: typeof c.mappedTo === 'string' && c.mappedTo.trim() ? c.mappedTo.trim() : null,
    });
  }
  return { concepts, ignored };
}

/**
 * Decide which required concepts the context pack covers.
 *
 * A concept is covered when
 * - its `mappedTo` names a dataset, `dataset.field` or metric that exists in
 *   the pack (a name the pack does not hold counts as unmapped);
 * - its phrase names a dataset, field or metric of the pack by name, label or
 *   synonym, or names a retrieval hit whose source is `lexical` or `both`;
 * - it is a `filter_value` with an entry in the pack's `valueMatches`.
 *
 * An uncovered measure or entity is `missing` (the question is unanswerable);
 * an uncovered attribute or filter value is `unresolved` (a plan ambiguity).
 *
 * With `question`, a concept that shares no word with the question is ignored:
 * phrases must be the user's words, so a concept the model made up never
 * causes a refusal.
 */
export function checkConceptCoverage(
  requiredConcepts: unknown,
  pack: ContextPack | null | undefined,
  question?: string,
): ConceptCoverageResult {
  const { concepts, ignored: malformed } = normalizeRequiredConcepts(requiredConcepts);
  const result: ConceptCoverageResult = { covered: [], missing: [], unresolved: [], ignored: malformed };
  const emptyPack: ContextPack = {
    datasets: [],
    metrics: [],
    retrieval: [],
    valueMatches: [],
  } as unknown as ContextPack;
  const p = pack ?? emptyPack;
  const index = buildPackIndex(p);
  const lexicalHits = (p.retrieval ?? []).filter((h) => h.source === 'lexical' || h.source === 'both');
  const questionTokens = question !== undefined ? new Set(tokenize(question)) : null;

  for (const concept of concepts) {
    if (questionTokens && !tokenize(concept.phrase).some((t) => questionTokens.has(t))) {
      result.ignored++;
      continue;
    }

    const mapped = resolveMappedTo(concept.mappedTo, index);
    if (mapped) {
      result.covered.push({ ...concept, coveredBy: 'mapped', object: mapped });
      continue;
    }
    const term = index.objects.find((o) => o.terms.some((t) => phraseMatchesTerm(concept.phrase, t)));
    if (term) {
      result.covered.push({ ...concept, coveredBy: 'term', object: term.key });
      continue;
    }
    const hit = lexicalHits.find((h) => phraseMatchesTerm(concept.phrase, h.field ?? h.node) || phraseMatchesTerm(concept.phrase, h.node));
    if (hit) {
      result.covered.push({ ...concept, coveredBy: 'lexical_hit', object: hit.node });
      continue;
    }
    if (concept.kind === 'filter_value') {
      const value = matchValue(concept, p);
      if (value) {
        result.covered.push({ ...concept, coveredBy: 'value_match', object: value });
        continue;
      }
    }
    if (BLOCKING_CONCEPT_KINDS.has(concept.kind)) result.missing.push(concept);
    else result.unresolved.push(concept);
  }
  return result;
}

// ─── Metadata and refusal ───

/** `metadata.routing.conceptCoverage` of a check that ran. */
export function conceptCoverageInfo(result: ConceptCoverageResult): ConceptCoverageInfo {
  return { checked: true, missing: result.missing.map((c) => c.phrase) };
}

/** The pack's best datasets, at most `MAX_RELATED_DATASETS` (candidates first, then by score). */
export function relatedDatasets(pack: ContextPack | null | undefined, max = MAX_RELATED_DATASETS): ContextPackDataset[] {
  const datasets = [...(pack?.datasets ?? [])];
  datasets.sort(
    (a, b) => (a.role === b.role ? 0 : a.role === 'candidate' ? -1 : 1) || (b.score ?? 0) - (a.score ?? 0),
  );
  return datasets.slice(0, max);
}

/** The cannot-answer artifact of a question whose measure or entity the ontology does not hold. */
export function noMatchingDataArtifact(
  result: ConceptCoverageResult,
  pack: ContextPack | null | undefined,
): CannotAnswerArtifact {
  const missingConcepts = result.missing.map((c) => c.phrase);
  return {
    reason: NO_MATCHING_DATA,
    detail: `The ontology has no data for: ${missingConcepts.join(', ')}`,
    missingConcepts,
    availableDatasets: relatedDatasets(pack).map((d) => d.name),
  };
}

const oneLine = (text: string, max: number): string => {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/**
 * The Explainer's refusal for `no_matching_data`, written in code (no LLM
 * call): what is missing in the user's words, and the related data that
 * does exist (at most five datasets of the pack, never the whole ontology).
 */
export function buildNoMatchingDataAnswer(
  cannotAnswer: CannotAnswerArtifact,
  pack: ContextPack | null | undefined,
): { narrative: string; caveats: string[] } {
  const missing = cannotAnswer.missingConcepts?.length ? cannotAnswer.missingConcepts : [];
  const quoted = missing.map((m) => `"${m}"`);
  const lead = quoted.length
    ? `I cannot answer this question: the data available to me has nothing for ${quoted.join(', ')}. No query was run.`
    : 'I cannot answer this question: the data available to me does not hold what it asks about. No query was run.';

  const byName = new Map((pack?.datasets ?? []).map((d) => [d.name, d]));
  const names = cannotAnswer.availableDatasets?.length
    ? cannotAnswer.availableDatasets.slice(0, MAX_RELATED_DATASETS)
    : relatedDatasets(pack).map((d) => d.name);
  const related = names.map((n) => {
    const description = oneLine(byName.get(n)?.description ?? '', 140);
    return description ? `- **${n}**: ${description}` : `- **${n}**`;
  });
  const relatedSection = related.length ? `\n\n**Related data that does exist**:\n${related.join('\n')}` : '';
  const suggestion = `\n\n**Suggestion**: Ask about the data above, or add a dataset that holds ${quoted.length ? quoted.join(', ') : 'this data'} to the semantic model.`;

  return {
    narrative: `${lead}${relatedSection}${suggestion}`,
    caveats: [
      quoted.length
        ? `The ontology has no data for ${quoted.join(', ')}; no query was run.`
        : 'The ontology has no data for this question; no query was run.',
    ],
  };
}

/** A caveat when the coverage check could not run (nothing fails silently). */
export function conceptCoverageCaveats(info: ConceptCoverageInfo | null | undefined): string[] {
  if (!info || info.checked) return [];
  return ['The check that the ontology holds every concept of the question did not run; the answer may use a related column instead.'];
}
