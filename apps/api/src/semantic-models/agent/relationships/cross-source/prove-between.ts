/**
 * The proof of a relationship of a model with any number of sources: inside
 * its source when both datasets are in one, else across sources (#645). Used
 * by the recheck and by the check of an element before it is saved.
 */
import { parseDatasetSource, statedSourceKeys } from '../../../sources/dataset-source';
import { RunConnection, RunSource, connectionOfDataset } from '../../../sources/run-sources';
import { RelationshipProof, proveRelationship, queryDatasetObstacle } from '../prove-relationship';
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
  // #676: a query dataset over several sources is in no one connection: it runs in DuckDB, so a
  // relationship with one is always proven across sources, each statement reading one dataset
  const acrossSources = (d: unknown): boolean => {
    const parsed = parseDatasetSource(d, sources);
    return parsed.kind === 'query' && parsed.engine === 'duckdb';
  };
  const placeOf = (d: unknown): RunConnection | null =>
    acrossSources(d) ? { sourceKey: statedSourceKeys(d).join('+'), connectionId: '', database: '' } : connectionOfDataset(d, sources);
  const [from, to] = [fromDataset, toDataset].map(placeOf);
  // #673: a query dataset is read through its query, where its source is. One that cannot be read
  // (its query no longer passes the rules) is answered by the proof inside one source, before any statement
  const unreadable = [fromDataset, toDataset].some((d) => queryDatasetObstacle(d, sources, { acrossSources: true }) !== null);
  if (fromDataset && toDataset && !unreadable) {
    if (!from || !to) return unknownSourceProof(r, options.sampleKeys);
    // One source can cover several databases of its connection; a statement reads one
    if ([fromDataset, toDataset].some(acrossSources) || from.sourceKey !== to.sourceKey || from.database.toLowerCase() !== to.database.toLowerCase()) {
      return proveAcrossSources(r, { from, to }, { ...options, sources, queryDatasetsAcrossSources: true }, runner);
    }
  }
  // A dataset that does not exist fails there, before any statement
  const { connectionId = '', database = '' } = from ?? to ?? {};
  return proveRelationship(
    r,
    { connectionId, database, datasets: options.datasets, profiles: options.profiles, timeoutMs: options.timeoutMs, sources },
    runner,
  );
}
