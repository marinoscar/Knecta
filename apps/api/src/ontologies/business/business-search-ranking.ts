/**
 * Ranking of the business search (epic #202, BO.8). Pure and deterministic:
 * lexical scoring with the grounding tokeniser, then reciprocal rank fusion
 * with the vector ranking. Every tie is broken by id. Candidates are taken one
 * at a time, so a layer of any size is ranked page by page.
 */
import { questionTerms, scoreTerms, type QuestionTerms } from '../grounding/lexical';
import { RRF_K, reciprocalRankFusion } from '../grounding/fusion';
import type { BusinessConceptKind, BusinessSearchType } from './dto/business-search.dto';

export type BusinessSearchMatch = 'meaning' | 'name' | 'synonym' | 'sentence';
export type BusinessSearchMode = 'hybrid' | 'lexical';

/** One searchable element with the terms it is matched on. */
export interface BusinessSearchCandidate {
  type: BusinessSearchType;
  /** Concept name, relationship `Owner.name`, metric name, or rule key. */
  key: string;
  title: string;
  subtitle: string | null;
  snippet: string | null;
  /** The concept to centre the graph on (null when there is none). */
  concept: string | null;
  /** Concept candidates only: entity or value type. */
  conceptKind?: BusinessConceptKind;
  /** Name and display name. */
  nameTerms: string[];
  synonymTerms: string[];
  /** Relationship verbalizations (display names substituted) and rule text. */
  sentenceTerms: string[];
}

export interface BusinessSearchResult {
  type: BusinessSearchType;
  key: string;
  title: string;
  subtitle: string | null;
  snippet: string | null;
  /** Fused score normalised to (0, 1]: 1 is rank 1 in both rankings. */
  score: number;
  matchedBy: BusinessSearchMatch;
  concept: string | null;
  /** Concept results only: entity or value type (#851). */
  conceptKind?: BusinessConceptKind;
  /** Value type results only: the entity concept whose attribute it is; null when the layer names none. */
  ownerConcept?: string | null;
}

/** A vector hit: candidate id (`type:key`) and its cosine score. */
export interface VectorHit {
  id: string;
  score: number;
}

export function candidateId(type: BusinessSearchType, key: string): string {
  return `${type}:${key}`;
}

/** Highest possible RRF score (rank 1 in both lists). */
const MAX_RRF = 2 / (RRF_K + 1);

interface LexicalScore {
  id: string;
  score: number;
  matchedBy: Exclude<BusinessSearchMatch, 'meaning'>;
}

/** Lexical score of one candidate; the category with the best term wins (name, then synonym, then sentence on ties). */
export function scoreCandidate(q: QuestionTerms, c: BusinessSearchCandidate): LexicalScore | null {
  const name = scoreTerms(q, c.nameTerms);
  const synonym = c.synonymTerms.length > 0 ? scoreTerms(q, c.synonymTerms) : 0;
  const sentence = c.sentenceTerms.length > 0 ? scoreTerms(q, c.sentenceTerms) : 0;
  const best = Math.max(name, synonym, sentence);
  if (best <= 0) return null;
  const rest = name + synonym + sentence - best;
  const matchedBy = name === best ? 'name' : synonym === best ? 'synonym' : 'sentence';
  return { id: candidateId(c.type, c.key), score: best + 0.1 * rest, matchedBy };
}

const byScoreThenId = (a: LexicalScore, b: LexicalScore): number =>
  b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Ranks candidates for a query: lexical ranking over names, synonyms and
 * sentences, fused with the vector ranking (ids not among the candidates are
 * dropped).
 *
 * `add` takes the candidates in any order and keeps, of all of them, the id
 * and score of every lexical match, and the whole candidate only where it can
 * still be a result: a vector hit, or one of the `limit` best lexical matches.
 * (A match by words alone below that place always has `limit` better ones.)
 */
export class BusinessSearchRanker {
  private readonly q: QuestionTerms;
  private readonly vectorIds: Set<string>;
  private readonly vectorCandidates = new Map<string, BusinessSearchCandidate>();
  private readonly lexical: LexicalScore[] = [];
  private best: Array<{ match: LexicalScore; candidate: BusinessSearchCandidate }> = [];
  /** Candidates added so far. */
  count = 0;

  constructor(
    query: string,
    private readonly vectorHits: readonly VectorHit[],
    private readonly limit: number,
  ) {
    this.q = questionTerms(query);
    this.vectorIds = new Set(vectorHits.map((h) => h.id));
  }

  add(candidate: BusinessSearchCandidate): void {
    this.count += 1;
    const id = candidateId(candidate.type, candidate.key);
    if (this.vectorIds.has(id)) this.vectorCandidates.set(id, candidate);
    const match = scoreCandidate(this.q, candidate);
    if (!match) return;
    this.lexical.push(match);
    this.best.push({ match, candidate });
    if (this.best.length >= 4 * this.limit) this.trim();
  }

  private trim(): void {
    this.best.sort((a, b) => byScoreThenId(a.match, b.match));
    this.best = this.best.slice(0, this.limit);
  }

  /** At most `limit` results, best first. */
  results(): BusinessSearchResult[] {
    this.trim();
    this.lexical.sort(byScoreThenId);
    const lexicalMatch = new Map(this.lexical.map((l) => [l.id, l.matchedBy]));
    const byId = new Map(this.vectorCandidates);
    for (const b of this.best) byId.set(b.match.id, b.candidate);

    const vector = this.vectorHits
      .filter((h) => this.vectorCandidates.has(h.id))
      .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((h) => h.id);

    const fused = reciprocalRankFusion(vector, this.lexical.map((l) => l.id));
    return fused.slice(0, this.limit).map((hit) => {
      const c = byId.get(hit.key)!;
      return {
        type: c.type,
        key: c.key,
        title: c.title,
        subtitle: c.subtitle,
        snippet: c.snippet,
        score: Math.round((hit.score / MAX_RRF) * 10_000) / 10_000,
        matchedBy: lexicalMatch.get(hit.key) ?? 'meaning',
        concept: c.concept,
        ...(c.conceptKind ? { conceptKind: c.conceptKind } : {}),
      };
    });
  }
}
