import type { GroundingCatalog } from './grounding/grounding.service';

/**
 * Whether every dataset and field of an ontology's graph has its embedding.
 * `OntologiesService` logs a failed embedding run and goes on, so an install
 * that needs the embeddings (benchmark suites, sample data) checks it here.
 */
export function embeddingCoverage({ datasets, fieldCount, embeddedFieldCount }: Pick<GroundingCatalog, 'datasets' | 'fieldCount' | 'embeddedFieldCount'>) {
  const embedded = datasets.filter((d) => d.embedded).length;
  return {
    complete: datasets.length > 0 && embedded === datasets.length && embeddedFieldCount >= fieldCount,
    counts: `${embedded}/${datasets.length} datasets, ${embeddedFieldCount}/${fieldCount} fields`,
  };
}
