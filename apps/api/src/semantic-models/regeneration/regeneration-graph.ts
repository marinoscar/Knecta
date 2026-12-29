/**
 * SMQ.16 (#324): how the generation graph runs for a regeneration. The nodes
 * are the same; these helpers limit them to the tables in scope:
 *
 * - `describe_datasets`: generated dataset names are aligned with the model
 *   (`alignGeneratedNames`).
 * - Relationship and metric nodes see the other datasets of the model as
 *   context (read-only), so a join between a dataset in scope and another
 *   one can be found and proved; their output is then cut back to what
 *   touches a dataset in scope. Nothing the nodes do to a context dataset is
 *   kept.
 * - `propose_metrics` is skipped unless the run asked for metrics.
 * - `assemble_model` merges the run's partial document into the stored one
 *   (`mergeRegeneration`), so verification sees a whole model.
 * - `verify_model` findings are kept only for elements this run produced:
 *   an accepted, edited or out-of-scope element is never repaired.
 */
import type { AgentStateType } from '../agent/state';
import type { OSIDataset, OSIRelationship } from '../agent/osi/types';
import type { MetricsProposalReport } from '../agent/report/run-report';
import { definitionOf, elementId } from '../elements/element-document';
import { alignGeneratedNames } from './merge-regeneration';
import { TableKeys } from '../sources/dataset-source';
import { candidateEnds } from '../agent/types/relationship-candidate';

type Obj = Record<string, any>;
type NodeOut = Partial<AgentStateType> & Record<string, unknown>;
/** `config` holds the abort signal of the run. */
type NodeFn = (state: AgentStateType, config?: { signal?: AbortSignal }) => Promise<NodeOut>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Reason recorded when metrics are not proposed again (`metrics.answerReason`). */
export const METRICS_NOT_IN_SCOPE = 'not_in_scope';

/** Nodes that see the other datasets of the model as read-only context. */
const CONTEXT_NODES = new Set([
  'discover_relationships',
  'generate_relationships',
  'prove_relationships',
  'cross_source_relationships',
  'propose_metrics',
  'check_metrics',
]);

/** Datasets of the stored model the run does not regenerate (context for joins and metrics). */
export function contextDatasets(state: AgentStateType): OSIDataset[] {
  const ctx = state.regeneration;
  if (!ctx) return [];
  const own = new Set([...ctx.datasets, ...state.datasets.map((d) => d.name)]);
  const stored: unknown[] = Array.isArray(definitionOf(ctx.base)?.datasets) ? definitionOf(ctx.base)!.datasets : [];
  const keys = new TableKeys([...stored, ...state.datasets]);
  const ownTables = new Set(state.datasets.map((d) => keys.ofDataset(d)).filter(Boolean));
  return stored
    .filter((d: unknown): d is OSIDataset => isObj(d) && typeof (d as Obj).name === 'string')
    .filter((d: OSIDataset) => !own.has(d.name) && !ownTables.has(keys.ofDataset(d)))
    .map((d: OSIDataset) => JSON.parse(JSON.stringify(d)));
}

/** Relationships of the stored model between context datasets (metric join paths). */
export function contextRelationships(state: AgentStateType): OSIRelationship[] {
  const ctx = state.regeneration;
  if (!ctx) return [];
  const scope = new Set([...ctx.datasets, ...state.datasets.map((d) => d.name)]);
  const rels = definitionOf(ctx.base)?.relationships;
  return (Array.isArray(rels) ? rels : [])
    .filter((r: unknown): r is OSIRelationship => isObj(r) && typeof (r as Obj).name === 'string')
    .filter((r: OSIRelationship) => !scope.has(r.from) && !scope.has(r.to))
    .map((r: OSIRelationship) => JSON.parse(JSON.stringify(r)));
}

/** Cut a node's output back to the datasets in scope. Pure. */
export function limitOutputToScope(name: string, out: NodeOut, state: AgentStateType): NodeOut {
  const own = new Set(state.datasets.map((d) => d.name));
  const keys = new TableKeys([...state.datasets, ...contextDatasets(state)]);
  const ownTables = new Set(state.datasets.map((d) => keys.ofDataset(d)).filter(Boolean));
  const touches = (r: { from: string; to: string }) => own.has(r.from) || own.has(r.to);
  const next: NodeOut = { ...out };
  if (Array.isArray(next.datasets)) next.datasets = (next.datasets as OSIDataset[]).filter((d) => own.has(d.name));
  if (name === 'discover_relationships' && Array.isArray(next.relationshipCandidates)) {
    next.relationshipCandidates = next.relationshipCandidates.filter(
      (c) => candidateEnds(c).some((end) => ownTables.has(keys.of(end))),
    );
  }
  if (Array.isArray(next.relationshipProposals)) next.relationshipProposals = next.relationshipProposals.filter(touches);
  if (Array.isArray(next.relationships)) next.relationships = (next.relationships as OSIRelationship[]).filter(touches);
  if (Array.isArray(next.relationshipOutcomes)) next.relationshipOutcomes = next.relationshipOutcomes.filter((o) => touches(o.fragment));
  return next;
}

/**
 * The node as it runs in a regeneration: context datasets (and, for the
 * metric nodes, context relationships) added to its input, its output cut
 * back to the scope. Returns the node unchanged for a new model.
 */
export function scopedNode(name: string, node: NodeFn): NodeFn {
  return async (state, config) => {
    const ctx = state.regeneration;
    if (!ctx) return node(state, config);
    if (name === 'describe_datasets') {
      const out = await node(state);
      if (!Array.isArray(out.datasets)) return out;
      const aligned = alignGeneratedNames(ctx.base, { semantic_model: [{ datasets: out.datasets }] });
      return { ...out, datasets: definitionOf(aligned.document)!.datasets as OSIDataset[] };
    }
    if (name === 'propose_metrics' && !ctx.includeMetrics) {
      const metricsProposal: MetricsProposalReport = {
        answer: 'skipped',
        reason: METRICS_NOT_IN_SCOPE,
        calls: 0,
        groups: 0,
        proposed: 0,
        dropped: 0,
        truncated: 0,
        renamed: 0,
      };
      return { proposedMetrics: [], metricsProposal };
    }
    // Only the relationship and metric nodes see context datasets; the others
    // (profile, assemble, verify, repair) run on the scope as it is
    if (!CONTEXT_NODES.has(name)) return node(state, config);
    const withMetrics = name === 'propose_metrics' || name === 'check_metrics';
    const input: AgentStateType = {
      ...state,
      datasets: [...state.datasets, ...contextDatasets(state)],
      ...(withMetrics ? { relationships: [...(state.relationships ?? []), ...contextRelationships(state)] } : {}),
    };
    const out = await node(input, config);
    return limitOutputToScope(name, out ?? {}, state);
  };
}

/**
 * `verify_model` findings of a regeneration, kept only for elements the run
 * produced (`regenerationOwned`); the rest are dropped and counted on the
 * review (`outOfScopeFindings`). Pure.
 */
export function limitFindingsToRun(out: NodeOut, state: AgentStateType): NodeOut {
  if (!state.regeneration) return out;
  const owned = new Set(state.regenerationOwned ?? []);
  const keep = (f: { elementKey?: string; elementKind?: string }) =>
    !!f.elementKey && !!f.elementKind && owned.has(elementId(f.elementKind as any, f.elementKey));
  const next: NodeOut = { ...out };
  let dropped = 0;
  if (Array.isArray(next.verifyFindings)) {
    const kept = next.verifyFindings.filter(keep);
    dropped = next.verifyFindings.length - kept.length;
    next.verifyFindings = kept;
  }
  if (next.review && Array.isArray(next.review.findings)) {
    const kept = next.review.findings.filter(keep);
    next.review = { ...next.review, findings: kept, outOfScopeFindings: next.review.findings.length - kept.length } as any;
  } else if (dropped > 0 && next.review) {
    next.review = { ...next.review, outOfScopeFindings: dropped } as any;
  }
  return next;
}
