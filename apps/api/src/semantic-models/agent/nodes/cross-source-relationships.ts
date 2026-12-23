/**
 * `cross_source_relationships` (#644): the step for relationships between
 * tables of different connections. It runs after `prove_relationships`, only
 * in a run with several sources, and finds nothing yet: #645 gives
 * `findCrossSourceRelationships` its body. Nothing before this step proposes
 * or proves such a relationship.
 */
import type { AgentStateType } from '../state';
import type { OSIDataset, OSIRelationship } from '../osi/types';
import type { TableProfile } from '../profile/table-profile';
import type { RelationshipOutcome } from '../relationships/relationship-outcome';
import type { RunSource } from '../../sources/run-sources';

export interface CrossSourceInput {
  /** Every dataset of the run; in a regeneration, those of the model too. Each names its source (`source_key`). */
  datasets: OSIDataset[];
  /** Profiles of the tables this run read, each with its `sourceKey` and `database`. */
  profiles: TableProfile[];
  sources: RunSource[];
  /** The relationships kept so far, all inside one source. Names must stay unique. */
  relationships: OSIRelationship[];
}

/** One outcome per relationship across sources, with its check: `inModel` says whether the document gets it. */
export type FindCrossSourceRelationships = (input: CrossSourceInput) => Promise<RelationshipOutcome[]>;

export const findCrossSourceRelationships: FindCrossSourceRelationships = async () => [];

export function createCrossSourceRelationshipsNode(find: FindCrossSourceRelationships = findCrossSourceRelationships) {
  return async (state: AgentStateType) => {
    const found = await find({
      datasets: state.datasets,
      profiles: state.tableProfiles ?? [],
      sources: state.sources,
      relationships: state.relationships ?? [],
    });
    if (found.length === 0) return {};
    return {
      relationships: [...(state.relationships ?? []), ...found.filter((o) => o.inModel).map((o) => o.fragment)],
      relationshipOutcomes: [...(state.relationshipOutcomes ?? []), ...found],
    };
  };
}
