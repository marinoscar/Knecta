import type { ContextPack } from '../../../ontologies/grounding/grounding.types';
import type { DataAgentStateType } from '../state';
import { queryDatasetFields } from './dataset-queries';
import { semanticContextFromPack } from './semantic-context-from-pack';

/**
 * Everything the graph's state holds of a context pack. One place, so that a
 * run, a research sub-run and a pack that grew during the run (#852) never
 * leave a node reading an older pack.
 */
export function packState(
  pack: ContextPack,
): Pick<DataAgentStateType, 'contextPack' | 'relevantDatasets' | 'relevantDatasetDetails' | 'semanticContext'> {
  return {
    contextPack: pack,
    relevantDatasets: pack.datasets.map((d) => d.name),
    relevantDatasetDetails: pack.datasets.map((d) => ({
      name: d.name,
      description: d.description,
      source: d.source,
      yaml: d.yaml,
      ...queryDatasetFields(d),
    })),
    semanticContext: semanticContextFromPack(pack),
  };
}
