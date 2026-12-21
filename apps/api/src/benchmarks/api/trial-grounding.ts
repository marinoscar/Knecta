/**
 * A trial's grounding for the trial page (BM.27, #293; docs/specs/BENCHMARKS.md
 * §11): the datasets of the context pack, with the ones the question needed
 * marked, and the join path the resolver returned. Pure.
 *
 * Read only from what the trial already stored: the assistant message
 * metadata the agent wrote (`discovery.packDatasets` or `datasetsUsed`, and
 * `joinPlan`) and the question's reference SQL. No LLM call, no warehouse
 * query. Dataset and relationship names only: never a value.
 */
import { extractReferenceTables, tableKey } from '../grading/retrieval';

export interface TrialGroundingDataset {
  name: string;
  /** One of the tables the reference SQL reads (false when `neededKnown` is false). */
  needed: boolean;
}

export interface TrialGroundingJoin {
  /** Many side. */
  from: string;
  /** One side. */
  to: string;
  /** Declared relationship name. */
  relationship: string;
}

export interface TrialGrounding {
  /** Datasets of the context pack, in pack order. */
  datasets: TrialGroundingDataset[];
  /** False when the question has no reference SQL, so no dataset can be marked as needed. */
  neededKnown: boolean;
  /**
   * Joins the resolver returned, across the plan's steps (de-duplicated, in
   * step order); `[]` when every step reads one dataset; null when no join
   * plan was recorded.
   */
  joinPath: TrialGroundingJoin[] | null;
}

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/** Pack datasets as `{ name, source }`: `discovery.packDatasets` when present, else `datasetsUsed` (names only). */
function packDatasets(metadata: Record<string, any>): Array<{ name: string; source: string | null }> | null {
  const discovery = isObject(metadata.discovery) ? metadata.discovery : null;
  if (discovery && Array.isArray(discovery.packDatasets)) {
    return discovery.packDatasets
      .filter((d: unknown) => isObject(d) && str(d.name))
      .map((d: Record<string, any>) => ({ name: d.name as string, source: str(d.source) ? d.source : null }));
  }
  if (Array.isArray(metadata.datasetsUsed)) {
    return metadata.datasetsUsed.filter(str).map((name: string) => ({ name, source: null }));
  }
  return null;
}

function edgesOf(tree: unknown): TrialGroundingJoin[] {
  if (!isObject(tree) || !Array.isArray(tree.edges)) return [];
  return tree.edges
    .filter((e: unknown) => isObject(e) && str(e.fromDataset) && str(e.toDataset))
    .map((e: Record<string, any>) => ({
      from: e.fromDataset as string,
      to: e.toDataset as string,
      relationship: str(e.relationshipName) ? (e.relationshipName as string) : '',
    }));
}

/**
 * The join path of a stored join plan. Version 2 plans: each step's tree; for
 * an ambiguous step, the alternatives' edges the SQL Builder used
 * (`relationshipsUsed`), none when it recorded no choice. Version 1 plans:
 * the edges of `joinPaths`. Null when the plan resolved no step (a
 * grounding error stores an empty plan): nothing was resolved, so nothing is
 * shown as the path.
 */
export function joinPathOf(joinPlan: unknown): TrialGroundingJoin[] | null {
  if (!isObject(joinPlan)) return null;
  const joins: TrialGroundingJoin[] = [];
  if (Array.isArray(joinPlan.steps) && joinPlan.steps.length > 0) {
    for (const step of joinPlan.steps) {
      if (!isObject(step)) continue;
      if (step.tree) {
        joins.push(...edgesOf(step.tree));
      } else if (Array.isArray(step.alternatives) && Array.isArray(step.relationshipsUsed)) {
        const used = new Set(step.relationshipsUsed.filter(str));
        for (const alt of step.alternatives) joins.push(...edgesOf(alt).filter((e) => used.has(e.relationship)));
      }
    }
  } else if (Array.isArray(joinPlan.joinPaths) && joinPlan.joinPaths.length > 0) {
    for (const path of joinPlan.joinPaths) joins.push(...edgesOf(path));
  } else {
    return null;
  }
  const seen = new Set<string>();
  return joins.filter((j) => {
    const key = `${j.relationship}|${j.from}|${j.to}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The grounding of one trial from its message metadata and the question's
 * reference SQL; null when the message recorded no context pack (no message,
 * a schema-only arm, or a run that ended before grounding).
 */
export function trialGrounding(metadata: unknown, referenceSql: string | null | undefined): TrialGrounding | null {
  if (!isObject(metadata)) return null;
  const datasets = packDatasets(metadata);
  const joinPath = joinPathOf(metadata.joinPlan);
  if (datasets === null && joinPath === null) return null;
  const referenceTables = extractReferenceTables(referenceSql);
  const needed = new Set(referenceTables);
  return {
    datasets: (datasets ?? []).map((d) => ({
      name: d.name,
      needed: needed.has(tableKey(d.name)) || (d.source !== null && needed.has(tableKey(d.source))),
    })),
    neededKnown: referenceTables.length > 0,
    joinPath,
  };
}
