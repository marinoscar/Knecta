/**
 * An ontology without a semantic model holds business concepts only (BF.1,
 * #1228): no data, no graph of datasets and no build. What needs the semantic
 * model is refused with one code, by the functions of this file only.
 */
import { ConflictException } from '@nestjs/common';

/** Body code of the 409 of an action that needs the semantic model of an ontology that has none. */
export const ONTOLOGY_NO_SEMANTIC_MODEL = 'ONTOLOGY_NO_SEMANTIC_MODEL';

export const noSemanticModel = (): ConflictException =>
  new ConflictException({
    code: ONTOLOGY_NO_SEMANTIC_MODEL,
    message: 'This ontology has business concepts only. It has no semantic model, so this is not available',
  });

/** 409 `ONTOLOGY_NO_SEMANTIC_MODEL`: the check of a request, before any work. */
export function assertHasSemanticModel<T extends { semanticModelId?: string | null }>(ontology: T): asserts ontology is T & { semanticModelId: string } {
  if (ontology.semanticModelId === null) throw noSemanticModel();
}
