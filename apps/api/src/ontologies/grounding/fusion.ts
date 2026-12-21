/**
 * Fusion, roll-up and candidate selection for grounding (DA2.6). Pure and
 * deterministic: every tie is broken by name.
 */
import type { ConceptReason, RetrievalSource } from './grounding.types';

/** Reciprocal rank fusion constant (Cormack et al.); damps the weight of rank 1. */
export const RRF_K = 60;

/**
 * Bonus added to a dataset's best hit for every extra hit (another field, the
 * dataset itself, or a metric), as a share of a rank-1 RRF score.
 */
export const EXTRA_HIT_BONUS = 0.1 / (RRF_K + 1);
/** Extra hits beyond this count add nothing (a wide table is not favoured for being wide). */
export const MAX_EXTRA_HITS = 5;

export interface FusedHit {
  key: string;
  score: number;
  source: RetrievalSource;
}

const byScoreThenKey = (a: { key: string; score: number }, b: { key: string; score: number }): number =>
  b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/**
 * Reciprocal rank fusion of a vector ranking and a lexical ranking (keys in
 * rank order, best first). score(key) = Σ 1 / (k + rank), rank from 1.
 */
export function reciprocalRankFusion(vector: string[], lexical: string[], k: number = RRF_K): FusedHit[] {
  const hits = new Map<string, { score: number; inVector: boolean; inLexical: boolean }>();
  const add = (keys: string[], which: 'inVector' | 'inLexical') => {
    const seen = new Set<string>();
    let rank = 0;
    for (const key of keys) {
      if (seen.has(key)) continue;
      seen.add(key);
      rank += 1;
      const hit = hits.get(key) ?? { score: 0, inVector: false, inLexical: false };
      hit.score += 1 / (k + rank);
      hit[which] = true;
      hits.set(key, hit);
    }
  };
  add(vector, 'inVector');
  add(lexical, 'inLexical');

  return [...hits.entries()]
    .map(([key, h]) => ({
      key,
      score: h.score,
      source: (h.inVector && h.inLexical ? 'both' : h.inVector ? 'vector' : 'lexical') as RetrievalSource,
    }))
    .sort(byScoreThenKey);
}

export interface DatasetRollup {
  name: string;
  /** Best hit plus EXTRA_HIT_BONUS per extra hit (at most MAX_EXTRA_HITS). */
  score: number;
  hitCount: number;
  /** Matched field names, best first. */
  matchedFields: string[];
}

export interface RollupInput {
  /** Fused dataset hits, keyed by dataset name. */
  datasets: FusedHit[];
  /** Fused field hits with their dataset and field name. */
  fields: Array<FusedHit & { dataset: string; field: string }>;
  /** Fused metric hits that count as matched, with the datasets each one uses. */
  metrics: Array<FusedHit & { datasets: string[] }>;
}

/**
 * Roll field and metric hits up to their datasets. A dataset's score is its
 * best hit (its own, a field's or a metric's) plus a small bonus per extra hit.
 */
export function rollUpToDatasets(input: RollupInput): DatasetRollup[] {
  const acc = new Map<string, { scores: number[]; fields: Array<{ field: string; score: number }> }>();
  const entry = (name: string) => {
    let e = acc.get(name);
    if (!e) {
      e = { scores: [], fields: [] };
      acc.set(name, e);
    }
    return e;
  };

  for (const d of input.datasets) entry(d.key).scores.push(d.score);
  for (const f of input.fields) {
    const e = entry(f.dataset);
    e.scores.push(f.score);
    e.fields.push({ field: f.field, score: f.score });
  }
  for (const m of input.metrics) {
    for (const ds of new Set(m.datasets)) entry(ds).scores.push(m.score);
  }

  return [...acc.entries()]
    .map(([name, e]) => {
      const scores = [...e.scores].sort((a, b) => b - a);
      const extra = Math.min(scores.length - 1, MAX_EXTRA_HITS);
      const matchedFields = e.fields
        .sort((a, b) => b.score - a.score || (a.field < b.field ? -1 : a.field > b.field ? 1 : 0))
        .map((f) => f.field)
        .filter((f, i, all) => all.indexOf(f) === i);
      return {
        name,
        score: (scores[0] ?? 0) + EXTRA_HIT_BONUS * Math.max(extra, 0),
        hitCount: scores.length,
        matchedFields,
      };
    })
    .sort((a, b) => byScoreThenKey({ key: a.name, score: a.score }, { key: b.name, score: b.score }));
}

export interface CandidateSelectionInput {
  /** Rolled-up datasets, best first. */
  ranked: DatasetRollup[];
  maxDatasets: number;
  /** Datasets used by matched metrics (added beyond the cap). */
  metricDatasets: string[];
  /** Datasets named in the previous turn's lineage (added beyond the cap). */
  lineageDatasets: string[];
  /** Datasets whose stored values the question names exactly (value index, added beyond the cap). */
  valueDatasets?: string[];
  /** Datasets referenced by retrieved verified queries (DA2.15, added beyond the cap). */
  verifiedDatasets?: string[];
  /**
   * Datasets matched business concepts map to (BO.13), best concept first,
   * with their `concept:<name>` reasons. At most `maxConceptDatasets` of them
   * are added beyond the cap; one already selected only gains the reasons.
   */
  conceptDatasets?: Array<{ dataset: string; reasons: ConceptReason[] }>;
  maxConceptDatasets?: number;
  /**
   * Datasets a Deep research sub-question needs whatever retrieval found
   * (#343): the datasets its brief concepts map to (`concept:<name>`) and the
   * datasets of the findings it depends on (`dependency`). Added beyond every
   * cap, after the verified datasets. Absent in Standard mode.
   */
  requiredDatasets?: Array<{ dataset: string; reasons: Array<'dependency' | ConceptReason> }>;
  /** Datasets that exist in the ontology; anything else is ignored. */
  known: Set<string>;
}

export interface SelectedCandidate {
  name: string;
  reasons: Array<'retrieved' | 'metric' | 'lineage' | 'value' | 'verified' | 'dependency' | ConceptReason>;
}

/**
 * The candidate set: the top `maxDatasets` retrieved datasets, plus the
 * datasets that matched metrics use, plus the datasets of the previous
 * turn's lineage, plus the datasets of exact value matches. Order: retrieved
 * by score, then metric-linked, then lineage, then value-matched.
 */
export function selectCandidates(input: CandidateSelectionInput): SelectedCandidate[] {
  const out = new Map<string, SelectedCandidate>();
  const add = (name: string, reason: SelectedCandidate['reasons'][number]) => {
    if (!input.known.has(name)) return;
    const existing = out.get(name);
    if (existing) {
      if (!existing.reasons.includes(reason)) existing.reasons.push(reason);
    } else {
      out.set(name, { name, reasons: [reason] });
    }
  };

  const cap = Math.max(0, Math.floor(input.maxDatasets));
  for (const d of input.ranked.filter((r) => input.known.has(r.name)).slice(0, cap)) add(d.name, 'retrieved');
  for (const name of [...input.metricDatasets].sort()) add(name, 'metric');
  for (const name of input.lineageDatasets) add(name, 'lineage');
  for (const name of input.valueDatasets ?? []) add(name, 'value');
  for (const name of input.verifiedDatasets ?? []) add(name, 'verified');
  for (const { dataset, reasons } of input.requiredDatasets ?? []) for (const reason of reasons) add(dataset, reason);
  let added = 0;
  const maxConcept = Math.max(0, Math.floor(input.maxConceptDatasets ?? Infinity));
  for (const { dataset, reasons } of input.conceptDatasets ?? []) {
    if (!input.known.has(dataset)) continue;
    if (!out.has(dataset)) {
      if (added >= maxConcept) continue;
      added += 1;
    }
    for (const reason of reasons) add(dataset, reason);
  }
  return [...out.values()];
}
