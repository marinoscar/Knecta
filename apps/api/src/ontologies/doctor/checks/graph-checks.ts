/**
 * OD.18 (#586): does the Neo4j graph of an ontology hold what PostgreSQL says
 * it should? Pure: `GraphCountReader` reads the actual counts. Counts, labels
 * and codes only; node properties are not compared.
 */
import { buildGraphPayload, graphPayloadCounts, type GraphCounts } from '../../utils/graph-payload.util';
import { DoctorCheckResult, DoctorEvidence, DoctorFindingCode, DoctorSeverity, RawFinding, doctorSubject, emptyAffects } from '../doctor.types';
import type { GraphCountResult } from '../graph-count-reader.service';
import { checkResult } from './check-helpers';

/** Layer note: the graph, or its business part, was not compared. */
export const GRAPH_CHECK_SKIPPED = 'graph_check_skipped';

export interface GraphCheckInput {
  expected: {
    /** From `expectedPhysicalCounts`; null when the stored model cannot be read as a graph. */
    physical: GraphCounts | null;
    /**
     * Row counts in PostgreSQL: `Concept` = `ontology_concepts`, `ConceptRelationship` =
     * `ontology_concept_relationships` of its concepts; both 0 for an ontology without
     * concepts. Read them, with the stale flag, next to the actual counts, so that an
     * edit during the run is not a difference.
     */
    business: { Concept: number; ConceptRelationship: number };
  };
  /** Not looked at when `outOfDate`, so it need not be read then. */
  actual: GraphCountResult | null;
  /** The graph is known not to match the stored model (built from an older one, being built, or its build failed): a difference is expected. */
  outOfDate: boolean;
  /** The stale flag of the business projection: its part is behind, and `projection_stale` says so. */
  projectionStale: boolean;
}

export interface GraphCheckResult {
  findings: RawFinding[];
  note?: typeof GRAPH_CHECK_SKIPPED;
}

/** What the graph of a stored model holds, by the code that writes it; null when the model has no graph. */
export function expectedPhysicalCounts(model: unknown): GraphCounts | null {
  try {
    return graphPayloadCounts(buildGraphPayload(model));
  } catch {
    return null;
  }
}

/** The findings of one part have their own subject key, so that each keeps its own fingerprint. */
function finding(code: DoctorFindingCode, severity: DoctorSeverity, key: string, evidence: DoctorEvidence): RawFinding {
  return {
    code,
    severity,
    layer: 'business_ontology',
    subject: { ...doctorSubject.ontology(), key },
    concepts: [],
    affects: emptyAffects(),
    evidence,
  };
}

const total = (counts: GraphCounts, names: string[]) => names.reduce((sum, name) => sum + (counts[name] ?? 0), 0);

function comparePart(part: 'physical' | 'business', expected: GraphCounts, actual: GraphCounts): RawFinding[] {
  const names = Object.keys(expected).sort();
  const labels = names.filter((name) => expected[name] !== (actual[name] ?? 0));
  if (labels.length === 0) return [];
  const evidence: DoctorEvidence = { part, expected: total(expected, names), actual: total(actual, names), labels };
  for (const label of labels) {
    evidence[`${label}_expected`] = expected[label];
    evidence[`${label}_actual`] = actual[label] ?? 0;
  }
  return [finding('graph_out_of_sync', 'degraded', `graph:${part}`, evidence)];
}

export function runGraphChecks({ expected, actual, outOfDate, projectionStale }: GraphCheckInput): GraphCheckResult {
  if (outOfDate) return { findings: [], note: GRAPH_CHECK_SKIPPED };
  if (!actual?.reachable) {
    return { findings: [finding('graph_unreachable', 'inconclusive', 'graph', { reason: actual?.reason ?? 'not_read' })] };
  }

  const findings = expected.physical
    ? comparePart('physical', expected.physical, actual.physical)
    : // Nothing to compare with: unknown, never "in sync"
      [finding('graph_out_of_sync', 'inconclusive', 'graph:physical', { part: 'physical', reason: 'model_unreadable' })];
  if (projectionStale) return { findings, note: GRAPH_CHECK_SKIPPED };
  return { findings: [...findings, ...comparePart('business', expected.business, actual.business)] };
}

/** The same as a layer result, to merge with the other ontology checks. `checked` counts the parts compared; a skipped part is not "ok". */
export function graphLayerResult(input: GraphCheckInput): DoctorCheckResult {
  const { findings, note } = runGraphChecks(input);
  const compared = !input.outOfDate && input.actual?.reachable === true;
  return checkResult('business_ontology', findings, {
    checked: compared ? (input.expected.physical ? 1 : 0) + (input.projectionStale ? 0 : 1) : 0,
    incomplete: note !== undefined,
    notes: note ? [note] : [],
  });
}
