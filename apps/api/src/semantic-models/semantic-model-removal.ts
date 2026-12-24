import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { isForeignKeyViolation } from '../common/utils/foreign-key-violation';
import type { PrismaService } from '../prisma/prisma.service';

/** An ontology that keeps a semantic model from being deleted. */
export interface ModelOntology {
  id: string;
  name: string;
}

/** Longer than the defaults: the model takes its elements, context and traces with it. */
const REMOVAL_TX_OPTIONS = { maxWait: 10_000, timeout: 50_000 };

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

export function semanticModelInUse(ontologies: ModelOntology[]): ConflictException {
  const count = ontologies.length;
  const message =
    count > 0
      ? `The semantic model is used by ${count} ${count === 1 ? 'ontology' : 'ontologies'}. Delete ${count === 1 ? 'it' : 'them'} first.`
      : 'The semantic model is in use. Try again.';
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

/**
 * The one way to delete a semantic model (#746): refused with 409
 * `SEMANTIC_MODEL_IN_USE` while an ontology of any status uses it. Its runs
 * stay, without a model; they go with the connection.
 *
 * The check and the delete hold the lock of the model's row. An ontology that
 * is being created holds a key share of that row, so the delete waits and then
 * sees it; one created later waits for the delete and is refused by the foreign
 * key. Returns the deleted model's name, null when there was no such model.
 */
export async function removeSemanticModel(prisma: PrismaService, id: string): Promise<{ name: string } | null> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM semantic_models WHERE id = ${id}::uuid FOR UPDATE`;
      const model = await tx.semanticModel.findUnique({ where: { id }, select: { name: true } });
      if (!model) return null;
      await assertSemanticModelNotInUse(tx, id);
      await tx.semanticModel.delete({ where: { id } });
      return model;
    }, REMOVAL_TX_OPTIONS);
  } catch (error) {
    if (isForeignKeyViolation(error)) throw semanticModelInUse(await findModelOntologies(prisma, id));
    throw error;
  }
}
