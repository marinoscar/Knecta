import type { PrismaService } from '../../prisma/prisma.service';
import { QueryDatasets, type StatementSource } from '../../semantic-models/sources/dataset-statement';
import { withQueryDatasets, type StatementDiscovery } from '../../semantic-models/sources/dataset-statement-discovery';
import { MODEL_SOURCES_INCLUDE, toModelSources } from '../../semantic-models/sources/source-rows';

/**
 * The warehouse calls for statements over one semantic model (#674): with a
 * query dataset in the model, each statement that names one is completed with
 * its checked query when it is sent. A model without one gets the service
 * itself, and nothing changes.
 */
export function discoveryOverModel<T extends StatementDiscovery>(discovery: T, model: unknown, sources: readonly StatementSource[]): T {
  return withQueryDatasets(discovery, new QueryDatasets(model, sources));
}

/**
 * The same for the semantic model of an ontology, read now: for code that has
 * the ontology and not its model (benchmark trials over an own ontology).
 */
export async function discoveryOverOntology<T extends StatementDiscovery>(
  prisma: Pick<PrismaService, 'ontology'>,
  discovery: T,
  ontologyId: string,
): Promise<T> {
  const ontology = await prisma.ontology.findUnique({
    where: { id: ontologyId },
    select: { semanticModel: { select: { model: true, sources: MODEL_SOURCES_INCLUDE } } },
  });
  const model = ontology?.semanticModel;
  if (!model) return discovery;
  return discoveryOverModel(discovery, model.model, toModelSources(model.sources));
}
