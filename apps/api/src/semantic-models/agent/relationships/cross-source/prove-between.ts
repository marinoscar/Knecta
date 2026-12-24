/**
 * The proof of a relationship of a model with any number of sources: inside
 * its source when both datasets are in one, else across sources (#645). Used
 * by the recheck and by the check of an element before it is saved.
 */
import { isQueryDataset } from '../../../sources/dataset-source';
import { RunSource, connectionOfDataset } from '../../../sources/run-sources';
import { RelationshipProof, proveRelationship } from '../prove-relationship';
import type { ProposedRelationship } from '../relationship-proposals';
import { CrossSourceProof, CrossSourceProofOptions, CrossSourceProofRunner, proveAcrossSources, unknownSourceProof } from './prove-across-sources';

export type AnyRelationshipProof = RelationshipProof | CrossSourceProof;

export const isCrossSourceProof = (proof: AnyRelationshipProof): proof is CrossSourceProof => 'kind' in proof.evidence;

export async function proveBetween(
  r: ProposedRelationship,
  sources: readonly RunSource[],
  options: CrossSourceProofOptions,
  runner: CrossSourceProofRunner,
): Promise<AnyRelationshipProof> {
  const [fromDataset, toDataset] = [r.from, r.to].map((name) => options.datasets.find((d) => d.name === name));
  const [from, to] = [fromDataset, toDataset].map((d) => connectionOfDataset(d, sources));
  // #670: with a query dataset at either end the proof inside one source answers, before any
  // statement: `inconclusive` with QUERY_DATASET_NOT_SUPPORTED_YET, whichever sources they are in
  const ofQuery = isQueryDataset(fromDataset) || isQueryDataset(toDataset);
  if (fromDataset && toDataset && !ofQuery) {
    if (!from || !to) return unknownSourceProof(r, options.sampleKeys);
    // One source can cover several databases of its connection; a statement reads one
    if (from.sourceKey !== to.sourceKey || from.database.toLowerCase() !== to.database.toLowerCase()) {
      return proveAcrossSources(r, { from, to }, options, runner);
    }
  }
  // A dataset that does not exist fails there, before any statement
  const { connectionId = '', database = '' } = from ?? to ?? {};
  return proveRelationship(
    r,
    { connectionId, database, datasets: options.datasets, profiles: options.profiles, timeoutMs: options.timeoutMs },
    runner,
  );
}
