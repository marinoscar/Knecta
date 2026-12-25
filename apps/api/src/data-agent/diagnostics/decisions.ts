import type { DiagnosticDecisions } from './bundle.types';

/** Reason codes of a pack dataset (`ContextPackDataset.reasons`); `concept:<name>` is the only one with a name. */
const DATASET_REASONS = new Set(['retrieved', 'metric', 'lineage', 'value', 'verified', 'dependency', 'coverage_retry', 'bridge']);
const OMITTED_REASONS = new Set(['over_dataset_cap', 'over_concept_cap', 'not_found']);

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : null);
const named = (v: unknown): Array<Rec & { name: string }> =>
  (Array.isArray(v) ? v : []).filter((x): x is Rec & { name: string } => typeof rec(x)?.name === 'string');
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/**
 * The grounding decisions of a stored message or of a bundle (DIAG2.1, #543):
 * named fields and known codes only, so anything else that ends up in the
 * stored object never reaches a bundle, at either level. Null when there is none.
 */
export function copyDecisions(value: unknown): DiagnosticDecisions | null {
  const d = rec(value);
  if (!d) return null;
  const caps = rec(d.caps);
  const trimming = rec(d.trimming);
  return {
    datasets: named(d.datasets).map((x) => ({
      name: x.name,
      role: str(x.role),
      score: num(x.score),
      reasons: strings(x.reasons).filter((r) => DATASET_REASONS.has(r) || r.startsWith('concept:')),
      matchedFields: strings(x.matchedFields),
    })),
    omittedDatasets: named(d.omittedDatasets)
      .filter((x) => OMITTED_REASONS.has(String(x.reason)))
      .map((x) => ({ name: x.name, score: num(x.score), rank: num(x.rank), reason: String(x.reason) })),
    concepts: named(d.concepts).map((x) => ({
      name: x.name,
      score: num(x.score),
      source: str(x.source),
      status: str(x.status),
      mapsTo: strings(x.mapsTo),
      inPack: bool(x.inPack),
    })),
    matchedConceptCount: num(d.matchedConceptCount),
    // #854: a count, never a date; absent on messages stored before it
    ...(num(d.timeRangeCount) !== null ? { timeRangeCount: num(d.timeRangeCount) } : {}),
    metrics: named(d.metrics).map((x) => ({ name: x.name, score: num(x.score), source: str(x.source) })),
    caps: {
      maxDatasets: num(caps?.maxDatasets),
      maxConcepts: num(caps?.maxConcepts),
      maxConceptDatasets: num(caps?.maxConceptDatasets),
    },
    trimming: trimming
      ? {
          applied: bool(trimming.applied),
          budgetTokens: num(trimming.budgetTokens),
          estimatedTokensBefore: num(trimming.estimatedTokensBefore),
          estimatedTokensAfter: num(trimming.estimatedTokensAfter),
          trimmedDatasets: strings(trimming.trimmedDatasets),
        }
      : null,
  };
}
