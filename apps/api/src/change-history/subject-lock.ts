import type { Prisma } from '@prisma/client';
import { lockUnlessDeleting } from '../ontologies/deletion/deletion-guard';
import { lockModelUnlessDeleting } from '../semantic-models/deletion/model-deletion-guard';
import type { HistorySubject } from './change-types';

/** The lock that the writers of a subject take, until the commit: 404 when it is gone, 409 when it is being deleted. */
export async function lockSubject(tx: Prisma.TransactionClient, subject: HistorySubject): Promise<void> {
  if ('semanticModelId' in subject) return lockModelUnlessDeleting(tx, subject.semanticModelId);
  // In the order of a write of the layer: its row, then the ontology
  await tx.$queryRaw`SELECT version FROM ontology_business_models WHERE ontology_id = ${subject.ontologyId}::uuid FOR UPDATE`;
  await lockUnlessDeleting(tx, subject.ontologyId);
}
