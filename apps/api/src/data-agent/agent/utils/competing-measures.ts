/**
 * Competing measures guard (#853).
 *
 * "What was oil production in October?" has two answers when a daily and a
 * monthly dataset both hold an oil volume. Nothing asked: the agent picked
 * one. This guard runs in code, with no model call, on the measures the
 * Router or the Planner labelled (`requiredConcepts`), against the names of
 * the whole ontology:
 *
 * - A measure competes when fields of different datasets match its phrase, by
 *   the rule of the concept coverage check (`phraseMatchesTerm`) on the
 *   field's name, label or synonyms. A field also matches when its own words
 *   and its dataset's words hold the whole phrase ("oil production" and
 *   `oil_volume` of `daily_production`). So a synonym in one dataset and a
 *   label in another compete like two names do.
 * - Time fields and key fields (a primary key, or either end of a declared
 *   relationship) are not measures and never compete.
 * - A metric of the model that matches the phrase wins: it is the definition.
 * - The question, a saved preference or the previous answer can name one.
 *
 * What still competes is asked, as a choice and never as a yes or no question
 * (#850); at the clarification round limit the query's own choice becomes a
 * stated assumption. The outcome is `metadata.routing.competingMeasures`:
 * names and counts only, never the question or a phrase.
 *
 * Off by default (`dataAgent.guards.competingMeasures`): a question asked for
 * nothing costs the user a round trip, so it waits for a benchmark.
 */
import { Logger } from '@nestjs/common';
import type { TopologyEdge } from '../../../ontologies/join-paths/join-path-resolver';
import type { GroundingCatalogDataset, OntologyMetric } from '../../../ontologies/neo-ontology.service';
import { normalizeText, questionTerms, tokenize } from '../../../ontologies/grounding/lexical';
import { phraseMatchesTerm, type CoveredConcept } from './concept-coverage';

/** Datasets offered for one measure, at most. */
export const MAX_COMPETING_CANDIDATES = 5;

/** Longest dataset description part shown in an option (characters). */
const MAX_HINT_CHARS = 100;

/** Longest measure phrase quoted in the question (characters). */
const MAX_PHRASE_CHARS = 60;

/** Words of a dataset's name that do not tell it from another. */
const NAMELESS_WORDS = new Set(tokenize('data dataset table view record row fact dim info detail'));

/** The names of the whole ontology, as the grounding service holds them. */
export interface MeasureCatalog {
  datasets: Array<Pick<GroundingCatalogDataset, 'name' | 'label' | 'description' | 'synonyms' | 'primaryKey' | 'fields'>>;
  metrics: Array<Pick<OntologyMetric, 'name' | 'synonyms'>>;
  relationships: Array<Pick<TopologyEdge, 'fromDataset' | 'toDataset' | 'fromColumns' | 'toColumns'>>;
}

/** Reads the catalog of the run's ontology; none when the guard is off. */
export type MeasureCatalogReader = () => Promise<MeasureCatalog>;

/** Outcome of the guard, stored as `metadata.routing.competingMeasures`. */
export interface CompetingMeasuresOutcome {
  /** False when the guard could not look; never a pass. */
  checked: boolean;
  /** Why it could not look: the ontology's names could not be read, or the concept coverage guard gave no measures. */
  reason?: 'catalog_unavailable' | 'no_concepts';
  /** Measures of the question that were looked up. */
  phrases: number;
  /** What competes for the first measure with more than one candidate; empty when none has. */
  candidates: Array<{ dataset: string; field: string }>;
  /** What chose between them; null when nothing did, or nothing had to. */
  resolvedBy: 'metric' | 'question' | 'preference' | 'previous_turn' | null;
  /** The datasets that were named (or the metric). */
  resolvedTo: string[];
  /** True when the question was asked. */
  clarified: boolean;
  /** Still ambiguous at the clarification round limit: the answer states its choice as an assumption. */
  roundLimitReached?: boolean;
  /** The dataset assumed at the round limit. */
  assumed?: string;
}

export interface CompetingMeasuresInput {
  /** The covered concepts of the concept coverage check (after #852); only measures are looked at. */
  concepts: CoveredConcept[];
  catalog: MeasureCatalog;
  question: string;
  /** Datasets of the context pack: offered first. */
  packDatasets: string[];
  preferences: Array<{ key: string; value: string }>;
  previousDatasets: string[];
  /** Datasets the model's query or plan reads: the assumption. */
  usedDatasets: string[];
}

export interface MeasureClarification {
  question: string;
  assumption: string;
}

export interface CompetingMeasuresResult {
  outcome: CompetingMeasuresOutcome;
  /** One per measure that still competes. Only the first is asked. */
  clarifications: Array<MeasureClarification & { assumed: string }>;
  /** True when a question the model wrote already offers two of the datasets that compete. */
  asksTheSame(question: string): boolean;
}

type CatalogDataset = MeasureCatalog['datasets'][number];

interface Candidate {
  dataset: CatalogDataset;
  field: string;
  /** Names of the dataset that no other candidate has, as token sequences. */
  terms: string[];
  /** Words of the dataset's names that no other candidate's names hold. */
  words: Set<string>;
}

const contentTokens = (text: string): string[] => [...questionTerms(text).tokens];
const sequence = (text: string): string => ` ${tokenize(text).join(' ')} `;
const namesOf = (d: CatalogDataset): string[] => [d.name, d.label, ...(d.synonyms ?? [])].filter((n) => n?.trim());
const fieldKey = (dataset: string, field: string) => `${dataset}.${field}`.toLowerCase();

/** Primary keys and both ends of every declared relationship. */
function keyFields(catalog: MeasureCatalog): Set<string> {
  const keys = new Set<string>();
  for (const d of catalog.datasets) for (const k of d.primaryKey ?? []) keys.add(fieldKey(d.name, k));
  for (const e of catalog.relationships) {
    for (const c of e.fromColumns) keys.add(fieldKey(e.fromDataset, c));
    for (const c of e.toColumns) keys.add(fieldKey(e.toDataset, c));
  }
  return keys;
}

/** 3: a name is the phrase; 2: a name holds the phrase; 1: only with the dataset's words; 0: no match. */
function fieldMatch(phrase: string, terms: string[], datasetWords: Set<string>): number {
  const wanted = contentTokens(phrase);
  if (terms.some((t) => normalizeText(t) === normalizeText(phrase))) return 3;
  if (terms.some((t) => phraseMatchesTerm(phrase, t))) return 2;
  const withDataset = terms.some((t) => {
    const words = new Set(contentTokens(t));
    const own = wanted.filter((w) => words.has(w));
    // The field itself must name part of it, by more than a generic word ("amount", "id")
    return own.length > 0 && phraseMatchesTerm(own.join(' '), t) && wanted.every((w) => words.has(w) || datasetWords.has(w));
  });
  return withDataset ? 1 : 0;
}

function candidatesFor(phrase: string, catalog: MeasureCatalog, keys: Set<string>, packDatasets: Set<string>): Candidate[] {
  const found: Array<{ dataset: CatalogDataset; field: string; score: number }> = [];
  for (const dataset of catalog.datasets) {
    const datasetWords = new Set(namesOf(dataset).flatMap(contentTokens));
    let best: { field: string; score: number } | null = null;
    for (const f of dataset.fields) {
      if (f.isTime || keys.has(fieldKey(dataset.name, f.name))) continue;
      const score = fieldMatch(phrase, [f.name, f.label, ...(f.synonyms ?? [])].filter((t) => t?.trim()), datasetWords);
      if (score > (best?.score ?? 0)) best = { field: f.name, score };
    }
    if (best) found.push({ dataset, ...best });
  }
  const inPack = (name: string) => (packDatasets.has(name) ? 1 : 0);
  const kept = found
    .sort((a, b) => inPack(b.dataset.name) - inPack(a.dataset.name) || b.score - a.score || a.dataset.name.localeCompare(b.dataset.name))
    .slice(0, MAX_COMPETING_CANDIDATES);

  // What tells one dataset from the others; the measure's own words never do
  const own = new Set(tokenize(phrase));
  const terms = kept.map((c) => new Set(namesOf(c.dataset).map(sequence)));
  const words = kept.map((c) => new Set(namesOf(c.dataset).flatMap(contentTokens)));
  const only = (sets: Array<Set<string>>, i: number) => [...sets[i]].filter((x) => sets.every((s, j) => j === i || !s.has(x)));
  return kept.map(({ dataset, field }, i) => ({
    dataset,
    field,
    terms: only(terms, i),
    words: new Set(only(words, i).filter((w) => !own.has(w) && !NAMELESS_WORDS.has(w))),
  }));
}

/** Candidates a text names: by a whole dataset name (the longest wins: "production monthly" is not "production"), else by a word only one of them has. */
function namedIn(text: string, candidates: Candidate[]): Candidate[] {
  const said = sequence(text);
  const byName = candidates.flatMap((candidate) => candidate.terms.filter((t) => said.includes(t)).map((term) => ({ candidate, term })));
  const words = new Set(tokenize(text));
  const longest = byName.filter((n) => !byName.some((o) => o.candidate !== n.candidate && o.term !== n.term && o.term.includes(n.term)));
  return candidates.filter((c) => longest.some((n) => n.candidate === c) || [...c.words].some((w) => words.has(w)));
}

function resolve(input: CompetingMeasuresInput, question: string, candidates: Candidate[]): { by: CompetingMeasuresOutcome['resolvedBy']; to: Candidate[] } {
  const inQuestion = namedIn(input.question, candidates);
  if (inQuestion.length > 0) return { by: 'question', to: inQuestion };
  for (const p of input.preferences) {
    const byValue = namedIn(p.value ?? '', candidates);
    if (byValue.length > 0) return { by: 'preference', to: byValue };
    // This very question was answered, in words of the user's own: do not ask it again
    if (p.key === question && p.value?.trim()) return { by: 'preference', to: [] };
    // A key that names every candidate is the question that was asked, not a choice
    const byKey = namedIn(p.key ?? '', candidates);
    if (byKey.length > 0 && byKey.length < candidates.length) return { by: 'preference', to: byKey };
  }
  const previous = new Set(input.previousDatasets);
  const before = candidates.filter((c) => previous.has(c.dataset.name));
  return before.length > 0 ? { by: 'previous_turn', to: before } : { by: null, to: [] };
}

/** What one row is: the start of the description, else the key. */
function hint(d: CatalogDataset): string {
  // Up to the first punctuation: a clause of its own could read as a yes or no question (#850)
  const text = (d.description ?? '').split(/[.;:,()?!\n]/)[0].trim();
  if (text) return text.length > MAX_HINT_CHARS ? `${text.slice(0, MAX_HINT_CHARS).trimEnd()}...` : text;
  return d.primaryKey?.length ? `one row per ${d.primaryKey.map(normalizeText).join(' and ')}` : '';
}

const orList = (items: string[]): string => `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;

function buildQuestion(phrase: string, candidates: Candidate[], used: Set<string>): MeasureClarification & { assumed: string } {
  const labelOf = (c: Candidate) => c.dataset.label?.trim() || c.dataset.name.replace(/_/g, ' ');
  const labels = candidates.map(labelOf);
  // Two datasets with one label are told apart by name
  const name = (c: Candidate) => (labels.filter((l) => l === labelOf(c)).length > 1 ? `${labelOf(c)} ${c.dataset.name}` : labelOf(c));
  const options = candidates.map((c) => {
    const h = hint(c.dataset);
    return h ? `${name(c)} (${h})` : name(c);
  });
  const chosen = candidates.find((c) => used.has(c.dataset.name)) ?? candidates[0];
  const measure = phrase.replace(/[^\p{L}\p{N}\s'-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_PHRASE_CHARS);
  return {
    question: `Which data should I use for ${measure}: ${orList(options)}?`,
    assumption: `Use ${name(chosen)} (${chosen.dataset.name}.${chosen.field}) for ${measure}.`,
    assumed: chosen.dataset.name,
  };
}

/** The guard. Pure: no I/O, no model call, logs nothing. */
export function checkCompetingMeasures(input: CompetingMeasuresInput): CompetingMeasuresResult {
  const { catalog } = input;
  const keys = keyFields(catalog);
  const pack = new Set(input.packDatasets);
  const used = new Set(input.usedDatasets);
  const metrics = new Set(catalog.metrics.map((m) => m.name));
  const measures = input.concepts.filter((c) => c.kind === 'measure');
  const outcome: CompetingMeasuresOutcome = {
    checked: true,
    phrases: measures.length,
    candidates: [],
    resolvedBy: null,
    resolvedTo: [],
    clarified: false,
  };
  const clarifications: CompetingMeasuresResult['clarifications'] = [];
  const open: Candidate[][] = [];
  const record = (candidates: Candidate[], by: CompetingMeasuresOutcome['resolvedBy'], to: string[]) => {
    outcome.candidates = candidates.map((c) => ({ dataset: c.dataset.name, field: c.field }));
    outcome.resolvedBy = by;
    outcome.resolvedTo = to;
  };

  for (const concept of measures) {
    const candidates = candidatesFor(concept.phrase, catalog, keys, pack);
    if (candidates.length < 2) continue;
    const metric =
      concept.object !== null && metrics.has(concept.object)
        ? concept.object
        : catalog.metrics.find((m) => [m.name, ...(m.synonyms ?? [])].some((t) => phraseMatchesTerm(concept.phrase, t)))?.name;
    const asked = buildQuestion(concept.phrase, candidates, used);
    const { by, to } = metric ? { by: 'metric' as const, to: [] } : resolve(input, asked.question, candidates);
    if (by) {
      if (outcome.candidates.length === 0) record(candidates, by, metric ? [metric] : to.map((c) => c.dataset.name));
      continue;
    }
    // An open measure is what the outcome is about, before one that something resolved
    if (clarifications.length === 0) record(candidates, null, []);
    clarifications.push(asked);
    open.push(candidates);
  }
  return {
    outcome,
    clarifications,
    asksTheSame: (question) => open.some((candidates) => namedIn(question, candidates).length > 1),
  };
}

const logger = new Logger('CompetingMeasures');

/**
 * Run the guard for a node: read the names, check, and say what to do. With
 * `mayAsk` false (the round limit) every open measure becomes an assumption.
 */
export async function runCompetingMeasures(
  read: MeasureCatalogReader,
  /** null: the concept coverage guard is off, or the model labelled no concepts. */
  concepts: CoveredConcept[] | null,
  input: Omit<CompetingMeasuresInput, 'catalog' | 'concepts'>,
  mayAsk: boolean,
): Promise<{
  outcome: CompetingMeasuresOutcome;
  ask: MeasureClarification | null;
  assumptions: MeasureClarification[];
  asksTheSame: CompetingMeasuresResult['asksTheSame'];
}> {
  const notChecked = (reason: NonNullable<CompetingMeasuresOutcome['reason']>) => ({
    outcome: { checked: false, reason, phrases: 0, candidates: [], resolvedBy: null, resolvedTo: [], clarified: false },
    ask: null,
    assumptions: [],
    asksTheSame: () => false,
  });
  if (!concepts) return notChecked('no_concepts');
  let catalog: MeasureCatalog;
  try {
    catalog = await read();
  } catch (error) {
    logger.warn(`The ontology's names could not be read: ${error instanceof Error ? error.message : String(error)}`);
    return notChecked('catalog_unavailable');
  }
  const { outcome, clarifications, asksTheSame } = checkCompetingMeasures({ ...input, concepts, catalog });
  const plain = clarifications.map(({ question, assumption }) => ({ question, assumption }));
  if (plain.length === 0) return { outcome, ask: null, assumptions: [], asksTheSame };
  return mayAsk
    ? { outcome: { ...outcome, clarified: true }, ask: plain[0], assumptions: [], asksTheSame }
    : {
        outcome: { ...outcome, roundLimitReached: true, assumed: clarifications[0].assumed },
        ask: null,
        assumptions: plain,
        asksTheSame,
      };
}

/** Caveat when the guard is on and could not look. */
export function competingMeasuresCaveats(outcome: CompetingMeasuresOutcome | null | undefined): string[] {
  if (!outcome || outcome.checked) return [];
  return ['It was not checked whether several datasets hold the measure of this question.'];
}
