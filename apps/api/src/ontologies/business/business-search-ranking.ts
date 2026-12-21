/**
 * Ranking of the business search (epic #202, BO.8). Pure and deterministic:
 * lexical scoring with the grounding tokeniser, then reciprocal rank fusion
 * with the vector ranking. Every tie is broken by id.
 */
import { questionTerms, scoreTerms, type QuestionTerms } from '../grounding/lexical';
import { RRF_K, reciprocalRankFusion } from '../grounding/fusion';
import type { BusinessSearchType } from './dto/business-search.dto';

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

/**
 * Rank candidates for a query: lexical ranking over names, synonyms and
 * sentences, fused with the vector ranking (ids not among the candidates are
 * dropped). Returns at most `limit` results, best first.
 */
export function rankBusinessSearch(
  query: string,
  candidates: BusinessSearchCandidate[],
  vectorHits: VectorHit[],
  limit: number,
): BusinessSearchResult[] {
  const q = questionTerms(query);
  const byId = new Map(candidates.map((c) => [candidateId(c.type, c.key), c]));

  const lexical: LexicalScore[] = [];
  for (const c of candidates) {
    const s = scoreCandidate(q, c);
    if (s) lexical.push(s);
  }
  lexical.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const lexicalMatch = new Map(lexical.map((l) => [l.id, l.matchedBy]));

  const vector = [...vectorHits]
    .filter((h) => byId.has(h.id))
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((h) => h.id);

  const fused = reciprocalRankFusion(vector, lexical.map((l) => l.id));
  return fused.slice(0, limit).map((hit) => {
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
    };
  });
}
