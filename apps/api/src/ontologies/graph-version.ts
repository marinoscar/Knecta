import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * `ontologies.graph_version` (SRV.1, #1404): every API process compares its
 * copy of an ontology's graph with it before using the copy. Not the version
 * of the graph's shape (`ONTOLOGY_GRAPH_VERSION`).
 *
 * Raise it after whatever may have changed the graph, in the transaction that
 * records the outcome where there is one.
 */
export async function bumpGraphVersion(db: Pick<Prisma.TransactionClient, '$executeRaw'>, ontologyId: string): Promise<void> {
  // Raw SQL so that `updatedAt`, which others read as a time of change, stays as it is
  await db.$executeRaw`UPDATE ontologies SET graph_version = graph_version + 1 WHERE id = ${ontologyId}::uuid`;
}

/**
 * The stored version, one read by primary key; null without the ontology, and
 * then nothing is kept in memory. Read it before loading what is kept under it:
 * the other order could keep an old copy under a new number.
 */
export async function readGraphVersion(prisma: Pick<PrismaService, 'ontology'>, ontologyId: string): Promise<number | null> {
  const row = await prisma.ontology.findUnique({ where: { id: ontologyId }, select: { graphVersion: true } });
  return row?.graphVersion ?? null;
}
