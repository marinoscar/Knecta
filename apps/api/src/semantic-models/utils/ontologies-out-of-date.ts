import type { PrismaService } from '../../prisma/prisma.service';
import type { OntologyReader } from './reachable-ontologies';
import { isOutOfDate } from './semantic-model-hash';

/** An ontology whose graph is not the one of its semantic model any more. */
export interface OutOfDateOntology {
  id: string;
  name: string;
  /** The model version its graph was built from; null for a graph built before it was recorded. */
  builtFromVersion: number | null;
}

/**
 * The ontologies on a model whose graph is not the one of `document`, by name:
 * those the reader reaches, and the number of the others.
 * Told by the stored hash, never by the version: a version also rises for a
 * change that leaves the graph as it is.
 */
export async function ontologiesOutOfDate(
  prisma: Pick<PrismaService, 'ontology'>,
  semanticModelId: string,
  document: unknown,
  { person, access }: OntologyReader,
): Promise<{ ontologies: OutOfDateOntology[]; hidden: number }> {
  const rows = await prisma.ontology.findMany({
    where: { semanticModelId },
    select: { id: true, name: true, sourceModelHash: true, sourceModelVersion: true },
    orderBy: { name: 'asc' },
  });
  const outOfDate = rows.filter((o) => isOutOfDate(o.sourceModelHash, document));
  const reached = await access.levelsOf(person, 'ontology', outOfDate.map((o) => o.id));
  const ontologies = outOfDate.filter((o) => reached.has(o.id)).map(({ id, name, sourceModelVersion }) => ({ id, name, builtFromVersion: sourceModelVersion }));
  return { ontologies, hidden: outOfDate.length - ontologies.length };
}
