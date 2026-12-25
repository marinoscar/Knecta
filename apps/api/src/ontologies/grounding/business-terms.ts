/**
 * Business terms in grounding (BO.13, #215; epic #202 Parts 3 and 4).
 *
 * Matches a question against the business layer's concepts (name, display
 * name, synonyms) and relationships (verbalizations), lexically and by
 * embedding, and turns the matches into the context pack's `concepts` and
 * `conceptRelationships`, inside the schema token budget.
 *
 * Pure and deterministic: the reads are done by `BusinessTermsReader`. No LLM
 * call. A business relationship is meaning only: it never becomes a join
 * (joins come only from the join path resolver over RELATES_TO).
 */
import { reciprocalRankFusion, type FusedHit } from './fusion';
import { questionTerms, rankLexical, type QuestionTerms } from './lexical';
import { CHARS_PER_TOKEN, estimateTokens } from './trim';
import type {
  ConceptReason,
  ContextPackConcept,
  ContextPackConceptRelationship,
  ContextPackConceptStatus,
} from './grounding.types';

/** Nodes asked from each scoped vector search over the business projection. */
export const CONCEPT_VECTOR_TOP_K = { concepts: 10, relationships: 10 } as const;
/** A concept or relationship found only by its embedding counts when it is among this many best hits. */
export const MATCHED_CONCEPT_VECTOR_RANK = 2;
/**
 * Lexical score a concept or relationship needs: a whole one-word term (2), a
 * whole phrase, or at least two words of a longer term (0.5 each). One shared
 * word of a long sentence is not a match.
 */
export const MIN_CONCEPT_LEXICAL_SCORE = 1;
/** Concepts and relationships the pack carries, at most. */
export const MAX_PACK_CONCEPTS = 8;
export const MAX_PACK_CONCEPT_RELATIONSHIPS = 8;
/** Datasets matched concepts may add to the candidates beyond `maxDatasets`. */
export const MAX_CONCEPT_DATASETS = 4;
/** Share of `schemaTokenBudget` the business terms may use; the dataset schemas get the rest. */
export const BUSINESS_TERMS_BUDGET_SHARE = 0.1;
/** Longest concept definition kept (characters) before the budget applies. */
export const MAX_CONCEPT_DESCRIPTION_CHARS = 800;
/** Shortest definition worth keeping when the budget cuts it. */
const MIN_DESCRIPTION_CHARS = 80;

export interface CatalogConcept {
  name: string;
  type: 'entity' | 'value';
  displayName: string | null;
  description: string | null;
  synonyms: string[];
  status: ContextPackConceptStatus;
  /** Dataset names, sorted. */
  mapsTo: string[];
}

export interface CatalogRelationship {
  /** `Owner.name` */
  key: string;
  owner: string;
  name: string;
  kind: string;
  description: string | null;
  /** Raw Ossie verbalizations with `{Concept}` / `{Concept:role}` placeholders. */
  verbalizes: string[];
  roleConcepts: string[];
}

export interface BusinessTermsCatalog {
  concepts: CatalogConcept[];
  relationships: CatalogRelationship[];
}

export interface BusinessVectorHits {
  concepts: Array<{ key: string; score: number }>;
  relationships: Array<{ key: string; score: number }>;
}

export interface BusinessTermMatches {
  /** Matched concepts, best first. */
  concepts: FusedHit[];
  /** Matched relationships, best first. */
  relationships: FusedHit[];
}

const PLACEHOLDER = /\{([^}:]+)(?::([^}]+))?\}/g;

const humanize = (s: string): string => s.replace(/_+/g, ' ').trim();

/** A relationship's sentences: placeholders filled with display names (or role names). */
export function relationshipSentences(rel: CatalogRelationship, displayNames: ReadonlyMap<string, string>): string[] {
  const sentences = rel.verbalizes
    .map((v) =>
      v.replace(PLACEHOLDER, (_m, concept: string, role?: string) => (role ? humanize(role) : displayNames.get(concept) ?? concept)),
    )
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 0);
  return [...new Set(sentences)];
}

export function displayNameMap(catalog: BusinessTermsCatalog): Map<string, string> {
  return new Map(catalog.concepts.map((c) => [c.name, c.displayName ?? humanize(c.name)]));
}

/** The terms a concept matches by: name, display name, synonyms. */
export function conceptTerms(c: Pick<CatalogConcept, 'name' | 'displayName' | 'synonyms'>): string[] {
  return [c.name, ...(c.displayName ? [c.displayName] : []), ...c.synonyms];
}

/**
 * Concepts and relationships that match the question: lexical matches (score
 * at least `MIN_CONCEPT_LEXICAL_SCORE`) fused with vector hits by reciprocal
 * rank fusion; a hit found only by its embedding counts when it is among the
 * `MATCHED_CONCEPT_VECTOR_RANK` best.
 */
export function matchBusinessTerms(
  question: string | QuestionTerms,
  catalog: BusinessTermsCatalog,
  vector: BusinessVectorHits = { concepts: [], relationships: [] },
): BusinessTermMatches {
  const q = typeof question === 'string' ? questionTerms(question) : question;
  const conceptNames = new Set(catalog.concepts.map((c) => c.name));
  const relKeys = new Set(catalog.relationships.map((r) => r.key));
  const names = displayNameMap(catalog);

  const lexConcepts = rankLexical(
    q,
    catalog.concepts.map((c) => ({ key: c.name, terms: conceptTerms(c) })),
  ).filter((h) => h.score >= MIN_CONCEPT_LEXICAL_SCORE);
  const lexRelationships = rankLexical(
    q,
    catalog.relationships.map((r) => ({ key: r.key, terms: relationshipSentences(r, names) })),
  ).filter((h) => h.score >= MIN_CONCEPT_LEXICAL_SCORE);

  const vecConcepts = vector.concepts.map((h) => h.key).filter((k) => conceptNames.has(k));
  const vecRelationships = vector.relationships.map((h) => h.key).filter((k) => relKeys.has(k));

  const keep = (fused: FusedHit[], vec: string[]) => {
    const top = new Set(vec.slice(0, MATCHED_CONCEPT_VECTOR_RANK));
    return fused.filter((h) => h.source !== 'vector' || top.has(h.key));
  };
  const concepts = keep(reciprocalRankFusion(vecConcepts, lexConcepts.map((h) => h.key)), vecConcepts);
  const relationships = keep(reciprocalRankFusion(vecRelationships, lexRelationships.map((h) => h.key)), vecRelationships);

  // A link between two or more matched concepts matches too ("which client buys from which merchant?")
  const matchedConcepts = new Set(concepts.map((h) => h.key));
  const linked = new Set(relationships.map((h) => h.key));
  for (const r of catalog.relationships) {
    const roles = [...new Set(r.roleConcepts.filter((c) => conceptNames.has(c)))];
    if (linked.has(r.key) || roles.length < 2 || !roles.every((c) => matchedConcepts.has(c))) continue;
    relationships.push({ key: r.key, score: 0, source: 'lexical' });
    linked.add(r.key);
  }
  return { concepts, relationships };
}

/**
 * Datasets the matched concepts map to, best concept first, each with the
 * reason `concept:<name>` of every matched concept that maps to it. Only
 * datasets in `known`.
 */
export function conceptDatasets(
  matches: FusedHit[],
  catalog: BusinessTermsCatalog,
  known: Set<string>,
): Array<{ dataset: string; reasons: ConceptReason[] }> {
  const byName = new Map(catalog.concepts.map((c) => [c.name, c]));
  const out = new Map<string, ConceptReason[]>();
  for (const hit of matches) {
    for (const ds of byName.get(hit.key)?.mapsTo ?? []) {
      if (!known.has(ds)) continue;
      const reasons = out.get(ds) ?? [];
      const reason: ConceptReason = `concept:${hit.key}`;
      if (!reasons.includes(reason)) reasons.push(reason);
      out.set(ds, reasons);
    }
  }
  return [...out.entries()].map(([dataset, reasons]) => ({ dataset, reasons }));
}

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function conceptTokens(c: ContextPackConcept): number {
  return estimateTokens(
    [c.name, c.displayName ?? '', c.description ?? '', c.synonyms.join(', '), c.mapsTo.join(', '), c.status ?? ''].join(' | '),
  ) + 8;
}

function relationshipTokens(r: ContextPackConceptRelationship): number {
  return estimateTokens([r.key, ...r.sentences].join(' | ')) + 4;
}

/** Estimated tokens of the business terms a pack carries. */
export function businessTermsTokens(concepts: readonly ContextPackConcept[], relationships: readonly ContextPackConceptRelationship[]): number {
  return concepts.reduce((n, c) => n + conceptTokens(c), 0) + relationships.reduce((n, r) => n + relationshipTokens(r), 0);
}

export interface BusinessTermsPack {
  concepts: ContextPackConcept[];
  conceptRelationships: ContextPackConceptRelationship[];
  /** Estimated tokens of both lists (chars / 4). */
  estimatedTokens: number;
  /** True when a concept or relationship was dropped or a definition cut for the budget. */
  trimmed: boolean;
}

/**
 * The pack's `concepts` and `conceptRelationships`: matched ones only, best
 * first, within `budgetTokens`. Definitions are cut to fit; whatever still
 * does not fit is dropped (lowest ranked first).
 */
export function buildBusinessTermsPack(
  matches: BusinessTermMatches,
  catalog: BusinessTermsCatalog,
  budgetTokens: number,
  rules: ReadonlyMap<string, string[]> = new Map(),
): BusinessTermsPack {
  const byName = new Map(catalog.concepts.map((c) => [c.name, c]));
  const relByKey = new Map(catalog.relationships.map((r) => [r.key, r]));
  const names = displayNameMap(catalog);
  let remaining = Math.max(0, Math.floor(budgetTokens));
  let trimmed = false;

  const concepts: ContextPackConcept[] = [];
  for (const hit of matches.concepts) {
    const c = byName.get(hit.key);
    if (!c) continue;
    if (concepts.length >= MAX_PACK_CONCEPTS) {
      trimmed = true;
      break;
    }
    const full = (c.description ?? '').trim();
    let description = full ? cut(full, MAX_CONCEPT_DESCRIPTION_CHARS) : null;
    const entry: ContextPackConcept = {
      name: c.name,
      displayName: c.displayName,
      description,
      synonyms: c.synonyms,
      status: c.status,
      mapsTo: c.mapsTo,
      matchedBy: hit.source,
      ...(rules.get(c.name)?.length ? { rules: rules.get(c.name) } : {}),
    };
    let tokens = conceptTokens(entry);
    if (tokens > remaining && description) {
      // Cut the definition to what is left; keep the concept if a useful part fits
      const room = (remaining - conceptTokens({ ...entry, description: '' })) * CHARS_PER_TOKEN;
      description = room >= MIN_DESCRIPTION_CHARS ? cut(full, room) : null;
      entry.description = description;
      tokens = conceptTokens(entry);
      trimmed = true;
    }
    if (tokens > remaining) {
      trimmed = true;
      break;
    }
    if (full && description !== full) entry.descriptionTrimmed = true;
    concepts.push(entry);
    remaining -= tokens;
  }

  const conceptRelationships: ContextPackConceptRelationship[] = [];
  for (const hit of matches.relationships) {
    const r = relByKey.get(hit.key);
    if (!r) continue;
    if (conceptRelationships.length >= MAX_PACK_CONCEPT_RELATIONSHIPS) {
      trimmed = true;
      break;
    }
    const sentences = relationshipSentences(r, names);
    const entry: ContextPackConceptRelationship = {
      key: r.key,
      sentences: sentences.length > 0 ? sentences : [`${names.get(r.owner) ?? r.owner} ${humanize(r.name)}`],
      concepts: r.roleConcepts,
      ...(r.description ? { description: r.description } : {}),
    };
    const tokens = relationshipTokens(entry);
    if (tokens > remaining) {
      trimmed = true;
      break;
    }
    conceptRelationships.push(entry);
    remaining -= tokens;
  }

  return { concepts, conceptRelationships, estimatedTokens: businessTermsTokens(concepts, conceptRelationships), trimmed };
}
