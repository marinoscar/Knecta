/**
 * An ontology without a semantic model holds business concepts only (BF.1,
 * #1228): no data, no graph of datasets and no build. What needs the semantic
 * model is refused with one code, by the functions of this file only. A person
 * connects one later (BF.9, #1236), once: it is never changed or taken away.
 */
import { ConflictException } from '@nestjs/common';

/** Body code of the 409 of an action that needs the semantic model of an ontology that has none. */
export const ONTOLOGY_NO_SEMANTIC_MODEL = 'ONTOLOGY_NO_SEMANTIC_MODEL';

export const noSemanticModel = (): ConflictException =>
  new ConflictException({
    code: ONTOLOGY_NO_SEMANTIC_MODEL,
    message: 'This ontology has business concepts only. It has no semantic model, so this is not available',
  });

/** Body code of the 409 of connecting a semantic model to an ontology that has one. */
export const ONTOLOGY_HAS_SEMANTIC_MODEL = 'ONTOLOGY_HAS_SEMANTIC_MODEL';

/** 409 `ONTOLOGY_HAS_SEMANTIC_MODEL`: the check of a connection, before any work and again under the lock of the ontology. */
export function assertHasNoSemanticModel(ontology: { semanticModelId?: string | null }): void {
  if (!ontology.semanticModelId) return;
  throw new ConflictException({
    code: ONTOLOGY_HAS_SEMANTIC_MODEL,
    message: 'This ontology already has a semantic model. It cannot be changed or removed',
  });
}

/** 409 `ONTOLOGY_NO_SEMANTIC_MODEL`: the check of a request, before any work. */
export function assertHasSemanticModel<T extends { semanticModelId?: string | null }>(ontology: T): asserts ontology is T & { semanticModelId: string } {
  if (ontology.semanticModelId === null) throw noSemanticModel();
}
