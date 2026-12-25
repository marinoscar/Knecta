import type { GroundedJoinTree } from '../types';
import type { DirectionLabels, JoinTree } from '../../../ontologies/join-paths/join-path-resolver';
import { labelDirections } from '../../../ontologies/join-paths/join-path-resolver';

/**
 * Fan-out guard (DA2.8, epic #108 findings F8, F11, F22).
 *
 * In an OSI relationship `fromDataset` is the many side and `toDataset` the
 * one side. Aggregating a measure after a one-to-many step multiplies it, and
 * joining two fact tables through a shared dimension does the same. The guard
 * classifies a step's join tree from the datasets whose columns it
 * aggregates, before any SQL is written:
 *
 * - `safe`: every step outward from each measure dataset is many-to-one.
 * - `fan_out`: walking out from a measure dataset crosses a one-to-many step.
 * - `multi_fact`: two or more measure datasets that are not on a single
 *   many-to-one chain (for example two facts sharing a dimension).
 */
export type FanOutClass = 'safe' | 'fan_out' | 'multi_fact';

/** What the guard needs from `JoinPathResolverService` (or the pure resolver module). */
export interface FanOutResolver {
  labelDirections(tree: JoinTree, measureDataset: string): DirectionLabels;
}

/** The pure resolver, for callers without the Nest service at hand. */
export const pureFanOutResolver: FanOutResolver = { labelDirections };

export interface FanOutResult {
  classification: FanOutClass;
  /** Why, in words the SQL Builder prompt and the message metadata can show. */
  reasons: string[];
}

/** Datasets reachable from `start` walking only many-to-one steps (start included). */
export function manyToOneReach(tree: GroundedJoinTree, start: string): Set<string> {
  const reached = new Set<string>([start]);
  let frontier = [start];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const node of frontier) {
      for (const e of tree.edges) {
        if (e.fromDataset === node && !reached.has(e.toDataset)) {
          reached.add(e.toDataset);
          next.push(e.toDataset);
        }
      }
    }
    frontier = next;
  }
  return reached;
}

/**
 * Classifies one join tree for the datasets whose columns the step aggregates.
 * A null tree (python step, unresolved) or no measure dataset is `safe`: there
 * is nothing to multiply. Measure datasets outside the tree are ignored and
 * reported.
 */
export function classifyFanOut(
  tree: GroundedJoinTree | null,
  measureDatasets: string[],
  resolver: FanOutResolver = pureFanOutResolver,
): FanOutResult {
  const reasons: string[] = [];
  if (!tree) return { classification: 'safe', reasons: ['No join tree: nothing is joined.'] };

  const measures: string[] = [];
  for (const m of measureDatasets ?? []) {
    if (!m || measures.includes(m)) continue;
    if (!tree.datasets.includes(m)) {
      reasons.push(`Measure dataset "${m}" is not part of the join tree; it was not checked.`);
      continue;
    }
    measures.push(m);
  }
  if (measures.length === 0) {
    reasons.push('No measure dataset in the join tree.');
    return { classification: 'safe', reasons };
  }

  // Two or more facts: safe only when one measure dataset reaches all the
  // others through many-to-one steps (a single chain). Otherwise each fact
  // multiplies the other.
  if (measures.length > 1) {
    const chained = measures.some((root) => {
      const reach = manyToOneReach(tree, root);
      return measures.every((m) => reach.has(m));
    });
    if (!chained) {
      reasons.push(
        `Measures come from ${measures.join(', ')}, which are not on a single many-to-one chain: joining them multiplies each one by the other's rows.`,
      );
      return { classification: 'multi_fact', reasons };
    }
  }

  let fanOut = false;
  for (const m of measures) {
    if (tree.edges.length === 0) continue;
    const labels = resolver.labelDirections(tree, m);
    for (const e of labels.edges) {
      if (e.direction === 'one_to_many') {
        fanOut = true;
        reasons.push(
          `Measure dataset ${m}: the join from ${e.walkFrom} to ${e.walkTo} ("${e.relationshipName}") is one-to-many, so ${m} rows are repeated once per matching ${e.walkTo} row.`,
        );
      }
    }
  }
  if (fanOut) return { classification: 'fan_out', reasons };

  reasons.push(`Every join outward from ${measures.join(', ')} is many-to-one.`);
  return { classification: 'safe', reasons };
}

const SEVERITY: Record<FanOutClass, number> = { safe: 0, fan_out: 1, multi_fact: 2 };

/** The more dangerous of two classifications (used across join alternatives). */
export function worseFanOut(a: FanOutClass, b: FanOutClass): FanOutClass {
  return SEVERITY[b] > SEVERITY[a] ? b : a;
}
