import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { LIVE_RUN_STATUSES } from './agent/run-cancellation';

/** An ontology that keeps a semantic model from being deleted. */
export interface ModelOntology {
  id: string;
  name: string;
}

/** The ontologies on a semantic model, whatever their status, but `ignoreOntologyIds`. */
export function findModelOntologies(
  client: Prisma.TransactionClient,
  semanticModelId: string,
  ignoreOntologyIds: string[] = [],
): Promise<ModelOntology[]> {
  return client.ontology.findMany({
    where: { semanticModelId, id: { notIn: ignoreOntologyIds } },
    select: { id: true, name: true },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
}

function semanticModelInUse(ontologies: ModelOntology[]): ConflictException {
  const count = ontologies.length;
  const message = `The semantic model is used by ${count} ${count === 1 ? 'ontology' : 'ontologies'}. Delete ${count === 1 ? 'it' : 'them'} first.`;
  return new ConflictException({ code: 'SEMANTIC_MODEL_IN_USE', message, details: { ontologies } });
}

/** 409 `SEMANTIC_MODEL_IN_USE` while an ontology uses the model. `ignoreOntologyIds`: ontologies the caller deletes first. */
export async function assertSemanticModelNotInUse(
  client: Prisma.TransactionClient,
  semanticModelId: string,
  ignoreOntologyIds: string[] = [],
): Promise<void> {
  const ontologies = await findModelOntologies(client, semanticModelId, ignoreOntologyIds);
  if (ontologies.length > 0) throw semanticModelInUse(ontologies);
}

/** 409 `RUN_IN_PROGRESS` while a run of the model is pending or running: its end would write to the model. */
export async function assertNoLiveRun(prisma: Pick<Prisma.TransactionClient, 'semanticModelRun'>, semanticModelId: string): Promise<void> {
  const live = await prisma.semanticModelRun.findFirst({
    where: { semanticModelId, status: { in: [...LIVE_RUN_STATUSES] } },
    select: { id: true },
  });
  if (!live) return;
  throw new ConflictException({
    code: 'RUN_IN_PROGRESS',
    message: 'A run of this semantic model is pending or running. Wait for it to end, or cancel it.',
    details: { runId: live.id },
  });
}
