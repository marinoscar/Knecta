/**
 * Grounding decisions (DIAG2.1, #543): why each dataset is in the context
 * pack, what matched and was left out, and the limits in force. Pure: it only
 * reads what `GroundingService.assemblePack` already computed, and copies
 * names, scores and codes. It changes nothing the prompts read.
 */
import type { DatasetRollup, FusedHit } from './fusion';
import type { CatalogConcept } from './business-terms';
import type { ContextPackDataset, ContextPackTrimming, GroundingDecisions, OmittedDatasetReason } from './grounding.types';

/** Most omitted datasets recorded. */
export const MAX_DECISION_OMITTED = 10;
/** Most matched concepts recorded (`matchedConceptCount` has them all). */
export const MAX_DECISION_CONCEPTS = 20;
/** Most matched metrics recorded. */
export const MAX_DECISION_METRICS = 10;

export interface GroundingDecisionsInput {
  /** The pack's datasets, in pack order. */
  datasets: ReadonlyArray<Pick<ContextPackDataset, 'name' | 'role' | 'score' | 'reasons' | 'matchedFields'>>;
  /** Every dataset that matched, best first (`rollUpToDatasets`). */
  ranked: readonly DatasetRollup[];
  /** Dataset names of the ontology's catalog. */
  known: ReadonlySet<string>;
  /** Datasets selected for the pack (candidates and bridges), found or not. */
  selected: readonly string[];
  /** Datasets the capped concepts map to, whether or not they were added. */
  conceptDatasets: readonly string[];
  /** Matched concepts, best first; empty without a business layer. */
  concepts: readonly FusedHit[];
  /** Concepts a research brief named that the text did not match. */
  briefConcepts?: ReadonlySet<string>;
  conceptCatalog: ReadonlyArray<Pick<CatalogConcept, 'name' | 'status' | 'mapsTo'>>;
  /** Names of the concepts the pack carries. */
  packConcepts: readonly string[];
  /** Time fields with a known date range (#854); undefined when none was looked up. */
  timeRangeCount?: number;
  /** Matched metrics, best first. */
  metrics: readonly FusedHit[];
  caps: GroundingDecisions['caps'];
  trimming: ContextPackTrimming;
}

const round = (n: number): number => Math.round(n * 1e6) / 1e6;

export function buildGroundingDecisions(input: GroundingDecisionsInput): GroundingDecisions {
  const inPack = new Set(input.datasets.map((d) => d.name));
  const selected = new Set(input.selected);
  const fromConcepts = new Set(input.conceptDatasets);
  const ranked = new Set(input.ranked.map((r) => r.name));

  const omittedReason = (name: string): OmittedDatasetReason => {
    if (selected.has(name) || !input.known.has(name)) return 'not_found';
    return fromConcepts.has(name) ? 'over_concept_cap' : 'over_dataset_cap';
  };
  const omittedDatasets: GroundingDecisions['omittedDatasets'] = [
    ...input.ranked.map((r, i) => ({ name: r.name, score: round(r.score), rank: i + 1, reason: omittedReason(r.name) })),
    // Selected for another reason (lineage, a bridge), but the graph returned nothing for it
    ...[...selected].filter((n) => !ranked.has(n)).map((name) => ({ name, score: 0, rank: null, reason: 'not_found' as const })),
  ]
    .filter((d) => !inPack.has(d.name))
    .slice(0, MAX_DECISION_OMITTED);

  const conceptByName = new Map(input.conceptCatalog.map((c) => [c.name, c]));
  const packConcepts = new Set(input.packConcepts);

  return {
    datasets: input.datasets.map((d) => ({
      name: d.name,
      role: d.role,
      score: d.score,
      reasons: [...d.reasons],
      matchedFields: [...d.matchedFields],
    })),
    omittedDatasets,
    concepts: input.concepts.slice(0, MAX_DECISION_CONCEPTS).map((h) => {
      const c = conceptByName.get(h.key);
      return {
        name: h.key,
        score: round(h.score),
        source: input.briefConcepts?.has(h.key) ? 'brief' : h.source,
        status: c?.status ?? null,
        mapsTo: [...(c?.mapsTo ?? [])],
        inPack: packConcepts.has(h.key),
      };
    }),
    matchedConceptCount: input.concepts.length,
    ...(input.timeRangeCount !== undefined ? { timeRangeCount: input.timeRangeCount } : {}),
    metrics: input.metrics.slice(0, MAX_DECISION_METRICS).map((h) => ({ name: h.key, score: round(h.score), source: h.source })),
    caps: { ...input.caps },
    trimming: { ...input.trimming, trimmedDatasets: [...input.trimming.trimmedDatasets] },
  };
}
