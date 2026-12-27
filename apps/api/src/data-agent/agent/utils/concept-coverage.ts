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
import type {
  ContextPack,
  ContextPackConcept,
  ContextPackDataset,
} from '../../../ontologies/grounding/grounding.types';
import { normalizeText, questionTerms, tokenize } from '../../../ontologies/grounding/lexical';
import { noDataYetCaveats, noDataYetSentence } from './result-caveats';
import type {
  CannotAnswerArtifact,
  CannotAnswerConcept,
  ConceptCoverageInfo,
  RequiredConcept,
  RequiredConceptKind,
} from '../types';

/** Reason code of a question whose measure or entity has no ontology term. */
export const NO_MATCHING_DATA = 'no_matching_data';

/**
 * Reason code of a question whose measure or entity is a business concept
 * with no data mapped to it yet (status `none`; BO.13, #215). Needs the concept in the pack: grounding
 * puts matching concepts there whenever the ontology has a business layer.
 */
export const NO_DATA_YET = 'no_data_yet';

/** Longest concept definition quoted in a `no_data_yet` refusal (characters). */
export const MAX_DEFINITION_CHARS = 600;

/** Related datasets the refusal lists, at most. */
export const MAX_RELATED_DATASETS = 5;

/** Concept kinds whose absence makes a question unanswerable. */
export const BLOCKING_CONCEPT_KINDS: ReadonlySet<RequiredConceptKind> = new Set(['measure', 'entity']);

const CONCEPT_KINDS: ReadonlySet<string> = new Set(['measure', 'entity', 'attribute', 'filter_value', 'derived']);

/** Inputs kept per derived concept (#852). */
const MAX_DERIVED_INPUTS = 10;

/** Longest phrase kept (characters); longer ones are cut. */
const MAX_PHRASE_LENGTH = 120;

/** Words too common in column names to identify an object on their own. */
export const GENERIC_WORDS: ReadonlySet<string> = new Set(['id', 'name', 'code', 'key', 'type', 'num', 'value', 'flag', 'desc', 'description', 'date']);

/** Words that name a calculation over other data, never data of their own (#852). */
const CALCULATION_WORDS = new Set(
  tokenize(
    'overrun underrun variance difference delta gap change growth increase decrease ratio share percentage percent rate ' +
      'average median rank ranking top largest smallest biggest highest lowest',
  ),
);

/** Words that only say which period a thing is measured in. */
const PERIOD_WORDS = new Set(tokenize('last previous prior current same earlier ago period year quarter month week day'));

const isNumber = (token: string): boolean => /^\d+$/.test(token);

/** How a covered concept was covered. */
export type ConceptCoverageSource = 'mapped' | 'term' | 'lexical_hit' | 'value_match' | 'concept' | 'derived';

export interface CoveredConcept extends RequiredConcept {
  coveredBy: ConceptCoverageSource;
  /**
   * The pack object that covers it (dataset, `dataset.field`, metric, or `dataset.field` of a value match);
   * null for `derived`, which no single object holds.
   */
  object: string | null;
}

export interface ConceptCoverageResult {
  covered: CoveredConcept[];
  /** Uncovered measures and entities: any one makes the question unanswerable. */
  missing: RequiredConcept[];
  /**
   * Missing concepts that name a business concept with no data mapped to it
   * yet (status `none`, BO.13), with that concept. Each is also in `missing`.
   */
  noDataYet?: Array<{ phrase: string; concept: ContextPackConcept }>;
  /** Uncovered attributes and filter values: a plan ambiguity, not a refusal. */
  unresolved: RequiredConcept[];
  /** Uncovered measures and entities that only name a calculation, taken as `derived` (#852); each is in `covered`. */
  reclassified: RequiredConcept[];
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

/**
 * True when a phrase only names a calculation (#852): "overruns", "10 largest
 * variances", "growth rate". Every content word is a calculation word, a
 * generic word or a number, so nothing in it can be missing data. "churn rate"
 * is not: "churn" names something the data may lack.
 */
export function namesOnlyCalculation(phrase: string): boolean {
  const generic = (t: string) => GENERIC_WORDS.has(t) || t === 'amount' || isNumber(t);
  return (
    tokenize(phrase).some((t) => CALCULATION_WORDS.has(t)) &&
    contentTokens(phrase).every((t) => CALCULATION_WORDS.has(t) || generic(t))
  );
}

/** A phrase without its period words ("revenue last year" → "revenue"), or null when that leaves nothing that names a thing. */
function withoutPeriod(phrase: string): string | null {
  const rest = contentTokens(phrase).filter((t) => !PERIOD_WORDS.has(t) && !isNumber(t));
  return rest.some((t) => !GENERIC_WORDS.has(t) && !CALCULATION_WORDS.has(t)) ? rest.join(' ') : null;
}

const namesOnlyPeriod = (phrase: string): boolean => {
  const words = contentTokens(phrase);
  return words.length > 0 && words.every((t) => PERIOD_WORDS.has(t) || isNumber(t));
};

/** True when a phrase names a business concept by name, display name or synonym (BO.13). */
export function phraseMatchesConcept(phrase: string, concept: Pick<ContextPackConcept, 'name' | 'displayName' | 'synonyms'>): boolean {
  const terms = [concept.name, ...(concept.displayName ? [concept.displayName] : []), ...(concept.synonyms ?? [])];
  return terms.some((t) => phraseMatchesTerm(phrase, t));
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
    const mappedTo = typeof c.mappedTo === 'string' && c.mappedTo.trim() ? c.mappedTo.trim() : null;
    if (c.kind !== 'derived') {
      concepts.push({ phrase, kind: c.kind as RequiredConceptKind, mappedTo });
      continue;
    }
    const derivedFrom = [...new Set(strings(c.derivedFrom).map((d) => d.trim().slice(0, MAX_PHRASE_LENGTH)))]
      .filter((d) => normalizeText(d) !== normalizeText(phrase))
      .slice(0, MAX_DERIVED_INPUTS);
    // "derived" with nothing it is computed from is believed only of a phrase that names a calculation and nothing else
    concepts.push(
      derivedFrom.length > 0 || namesOnlyCalculation(phrase)
        ? { phrase, kind: 'derived', mappedTo, derivedFrom }
        : { phrase, kind: 'measure', mappedTo },
    );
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
 * - it is a `filter_value` with an entry in the pack's `valueMatches`;
 * - it is `derived` and everything it is computed from is covered (#852).
 *
 * An uncovered measure or entity is `missing` (the question is unanswerable);
 * an uncovered attribute or filter value is `unresolved` (a plan ambiguity).
 * A `derived` concept is never missing: an input the pack does not hold is
 * reported in its place. A measure or entity that only names a calculation is
 * taken as `derived` (`reclassified`), whatever the model called it, unless
 * the business model defines it and has no data for it.
 *
 * With `question`, a concept that shares no word with the question is ignored:
 * phrases must be the user's words, so a concept the model made up never
 * causes a refusal.
 */
export interface ConceptCoverageOptions {
  /**
   * Information questions (DA3.6) ask what a term means, not for its data: a
   * business concept in the pack covers its phrase whatever its status.
   */
  definitionsOnly?: boolean;
}

export function checkConceptCoverage(
  requiredConcepts: unknown,
  pack: ContextPack | null | undefined,
  question?: string,
  options: ConceptCoverageOptions = {},
): ConceptCoverageResult {
  const { concepts, ignored: malformed } = normalizeRequiredConcepts(requiredConcepts);
  const result: ConceptCoverageResult = { covered: [], missing: [], unresolved: [], reclassified: [], ignored: malformed };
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
  // Business concepts (BO.13): in the pack whenever the ontology has a business layer
  const packConcepts = p.concepts ?? [];
  const packDatasets = new Set((p.datasets ?? []).map((d) => d.name));

  /** The pack object that holds a concept, or null. */
  const cover = (concept: RequiredConcept): CoveredConcept | null => {
    const mapped = resolveMappedTo(concept.mappedTo, index);
    if (mapped) return { ...concept, coveredBy: 'mapped', object: mapped };
    const term = index.objects.find((o) => o.terms.some((t) => phraseMatchesTerm(concept.phrase, t)));
    if (term) return { ...concept, coveredBy: 'term', object: term.key };
    const hit = lexicalHits.find((h) => phraseMatchesTerm(concept.phrase, h.field ?? h.node) || phraseMatchesTerm(concept.phrase, h.node));
    if (hit) return { ...concept, coveredBy: 'lexical_hit', object: hit.node };
    if (concept.kind === 'filter_value') {
      const value = matchValue(concept, p);
      if (value) return { ...concept, coveredBy: 'value_match', object: value };
    }
    // A business concept with data in the pack covers its synonyms too (BO.13)
    const business = businessOf(concept);
    const withData = business.find((c) => c.status !== 'none' && c.mapsTo.some((d) => packDatasets.has(d)));
    if (withData) return { ...concept, coveredBy: 'concept', object: withData.mapsTo.find((d) => packDatasets.has(d))! };
    if (options.definitionsOnly && business.length > 0) return { ...concept, coveredBy: 'concept', object: business[0].name };
    return null;
  };
  const businessOf = (concept: RequiredConcept) => packConcepts.filter((c) => phraseMatchesConcept(concept.phrase, c));
  const noDataOf = (concept: RequiredConcept) => businessOf(concept).find((c) => c.status === 'none');
  const miss = (concept: RequiredConcept) => {
    if (result.missing.some((m) => normalizeText(m.phrase) === normalizeText(concept.phrase))) return;
    result.missing.push(concept);
    const noData = noDataOf(concept);
    if (noData) (result.noDataYet ??= []).push({ phrase: concept.phrase, concept: noData });
  };

  const derived: RequiredConcept[] = [];
  for (const concept of concepts) {
    if (questionTokens && !tokenize(concept.phrase).some((t) => questionTokens.has(t))) {
      result.ignored++;
      continue;
    }
    const covered = cover(concept);
    if (covered) result.covered.push(covered);
    else if (concept.kind === 'derived') derived.push(concept);
    else if (!BLOCKING_CONCEPT_KINDS.has(concept.kind)) result.unresolved.push(concept);
    else if (namesOnlyCalculation(concept.phrase) && !noDataOf(concept)) {
      result.reclassified.push(concept);
      result.covered.push({ ...concept, kind: 'derived', derivedFrom: [], coveredBy: 'derived', object: null });
    } else miss(concept);
  }

  // ── Derived concepts (#852): each stands on what it is computed from ──
  const names = (input: string, c: RequiredConcept) =>
    normalizeText(input) === normalizeText(c.phrase) || phraseMatchesTerm(input, c.phrase);
  /** True when the pack holds one input; records the input when nothing does. */
  const holdsInput = (input: string, path: RequiredConcept[]): boolean => {
    if (namesOnlyPeriod(input) || namesOnlyCalculation(input) || result.covered.some((c) => names(input, c))) return true;
    const listed = derived.find((d) => names(input, d));
    if (listed && !path.includes(listed)) return holds(listed, path);
    // A filter value is never missing data, also as an input
    if (result.unresolved.some((c) => c.kind === 'filter_value' && names(input, c))) return true;
    const measure: RequiredConcept = { phrase: input, kind: 'measure', mappedTo: input };
    const thing = withoutPeriod(input);
    const covered = cover(measure) ?? (thing ? cover({ ...measure, phrase: thing, mappedTo: null }) : null);
    if (covered) result.covered.push({ ...covered, phrase: input });
    else miss({ ...measure, mappedTo: null });
    return covered !== null;
  };
  const holds = (concept: RequiredConcept, path: RequiredConcept[]): boolean =>
    // Every input is looked at, so that every missing one is named
    (concept.derivedFrom ?? []).map((input) => holdsInput(input, [...path, concept])).every(Boolean);
  for (const concept of derived) {
    if (holds(concept, [])) result.covered.push({ ...concept, coveredBy: 'derived', object: null });
  }
  // An attribute that a calculation needs is reported as missing, not also as unresolved
  result.unresolved = result.unresolved.filter((c) => !result.missing.some((m) => normalizeText(m.phrase) === normalizeText(c.phrase)));
  return result;
}

// ─── Metadata and refusal ───

/** `metadata.routing.conceptCoverage` of a check that ran. */
export function conceptCoverageInfo(result: ConceptCoverageResult): ConceptCoverageInfo {
  const noDataYet = [...new Set((result.noDataYet ?? []).map((n) => n.concept.name))];
  const filters = result.unresolved.filter((c) => c.kind === 'filter_value').length;
  return {
    checked: true,
    missing: result.missing.map((c) => c.phrase),
    ...(noDataYet.length ? { noDataYet } : {}),
    ...(result.unresolved.length ? { unresolved: result.unresolved.length } : {}),
    ...(filters ? { unresolvedFilters: filters } : {}),
    ...(result.reclassified.length ? { reclassified: result.reclassified.length } : {}),
  };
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
  const noDataYet = result.noDataYet ?? [];
  const availableDatasets = relatedDatasets(pack).map((d) => d.name);
  if (noDataYet.length === 0) {
    return {
      reason: NO_MATCHING_DATA,
      detail: `The ontology has no data for: ${missingConcepts.join(', ')}`,
      missingConcepts,
      availableDatasets,
    };
  }
  // BO.13: the business model defines the concept, but no data is mapped to it yet.
  // `no_data_yet` when every missing concept is such a concept; else no_matching_data with the concepts named.
  const concepts: CannotAnswerConcept[] = [];
  for (const { concept } of noDataYet) {
    if (concepts.some((c) => c.name === concept.name)) continue;
    concepts.push({
      name: concept.name,
      displayName: concept.displayName ?? concept.name,
      definition: concept.description ? oneLine(concept.description, MAX_DEFINITION_CHARS) : null,
    });
  }
  const allNoData = result.missing.every((m) => noDataYet.some((n) => n.phrase === m.phrase));
  return {
    reason: allNoData ? NO_DATA_YET : NO_MATCHING_DATA,
    detail: allNoData
      ? concepts.map(noDataYetSentence).join(' ')
      : `The ontology has no data for: ${missingConcepts.join(', ')}`,
    missingConcepts,
    availableDatasets,
    concepts,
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
  const concepts = cannotAnswer.concepts ?? [];
  const missing = cannotAnswer.missingConcepts?.length ? cannotAnswer.missingConcepts : [];
  const quoted = missing.map((m) => `"${m}"`);
  // BF.6, mode `on`: a query ran and its result was not used
  const ran = cannotAnswer.queriesRan ? 'The result of the query was not used.' : 'No query was run.';
  const lead =
    cannotAnswer.reason === NO_DATA_YET && concepts.length > 0
      ? `I cannot answer this question yet. ${concepts.map(noDataYetSentence).join(' ')} ${ran}`
      : cannotAnswer.unmatched
        ? `I cannot answer this question as it was asked: I could not match ${quoted.join(', ')} to the data available to me. No query was run.`
        : quoted.length
        ? `I cannot answer this question: the data available to me has nothing for ${quoted.join(', ')}. No query was run.`
        : 'I cannot answer this question: the data available to me does not hold what it asks about. No query was run.';
  // Business definitions of the concepts that have no data yet (BO.13)
  const definitions = concepts.length
    ? `\n\n${concepts
        .map((c) => `**${c.displayName}** (business model): ${c.definition ?? 'No definition recorded.'}`)
        .join('\n\n')}${
        cannotAnswer.reason !== NO_DATA_YET ? `\n\n${concepts.map(noDataYetSentence).join(' ')}` : ''
      }`
    : '';

  const byName = new Map((pack?.datasets ?? []).map((d) => [d.name, d]));
  const names = cannotAnswer.availableDatasets?.length
    ? cannotAnswer.availableDatasets.slice(0, MAX_RELATED_DATASETS)
    : relatedDatasets(pack).map((d) => d.name);
  const related = names.map((n) => {
    const description = oneLine(byName.get(n)?.description ?? '', 140);
    return description ? `- **${n}**: ${description}` : `- **${n}**`;
  });
  const relatedSection = related.length ? `\n\n**Related data that does exist**:\n${related.join('\n')}` : '';
  const suggestion =
    cannotAnswer.reason === NO_DATA_YET && concepts.length > 0
      ? `\n\n**Suggestion**: Ask about the data above, or map ${concepts.map((c) => c.displayName).join(', ')} to a dataset in the business model.`
      : cannotAnswer.unmatched
        ? `\n\n**Suggestion**: Ask again without ${quoted.join(', ')}, or name the data that holds it.`
        : `\n\n**Suggestion**: Ask about the data above, or add a dataset that holds ${quoted.length ? quoted.join(', ') : 'this data'} to the semantic model.`;

  return {
    narrative: `${lead}${definitions}${relatedSection}${suggestion}`,
    caveats:
      cannotAnswer.reason === NO_DATA_YET && concepts.length > 0
        ? noDataYetCaveats(cannotAnswer)
        : [
            cannotAnswer.unmatched
              ? `${quoted.join(', ')} could not be matched to the data; no query was run.`
              : quoted.length
              ? `The ontology has no data for ${quoted.join(', ')}; no query was run.`
              : 'The ontology has no data for this question; no query was run.',
            ...noDataYetCaveats(cannotAnswer),
          ],
  };
}

/** Caveats of the coverage check (nothing fails silently): it did not run, a filter matched nothing, or a second look changed the outcome (#852). */
export function conceptCoverageCaveats(info: ConceptCoverageInfo | null | undefined): string[] {
  if (!info) return [];
  return [
    ...(info.checked
      ? []
      : ['The check that the ontology holds every concept of the question did not run; the answer may use a related column instead.']),
    ...(info.unresolvedFilters ? ['A filter in the question could not be matched to stored data.'] : []),
    ...(info.retried?.recovered && info.missing.length === 0
      ? ['Some of the data this question needs was found only on a second search of the ontology.']
      : []),
  ];
}
