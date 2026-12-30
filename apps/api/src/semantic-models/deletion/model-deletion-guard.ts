/**
 * What keeps every other writer away from a semantic model that is being
 * deleted (#826). Pure helpers without a Nest dependency on the deletion
 * itself, so every writer can import them. The writers are listed in
 * `test/architecture/semantic-model-deletion.spec.ts`.
 */
import { ConflictException, HttpException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { itemNotFound } from '../../access/access-items';

/** Body code of the 409 of a write, a run or a second deletion of a semantic model that is being deleted. */
export const SEMANTIC_MODEL_DELETING = 'SEMANTIC_MODEL_DELETING';

export const semanticModelDeleting = (): ConflictException =>
  new ConflictException({ code: SEMANTIC_MODEL_DELETING, message: 'The semantic model is being deleted' });

export const isSemanticModelDeleting = (error: unknown): boolean =>
  error instanceof HttpException && (error.getResponse() as { code?: unknown } | null)?.code === SEMANTIC_MODEL_DELETING;

/** 409 `SEMANTIC_MODEL_DELETING`: the check of a request, before any work. */
export function assertModelNotDeleting(model: { status?: string | null }): void {
  if (model.status === 'deleting') throw semanticModelDeleting();
}

type Tx = Pick<Prisma.TransactionClient, '$queryRaw'>;

function assertThereAndNotDeleting(rows: { status: string }[], semanticModelId: string): void {
  if (rows?.length === 0) throw itemNotFound('semantic_model', semanticModelId);
  assertModelNotDeleting(rows?.[0] ?? {});
}

/**
 * First in every transaction that changes a model or its elements. The row
 * stays locked until the commit, in the mode the update of it takes anyway, and
 * the claim of a deletion takes the same row: either the write commits first
 * and the deletion finds its rows, or the write reads `deleting` and stops.
 * 404 when the model is gone already.
 */
export async function lockModelUnlessDeleting(tx: Tx, semanticModelId: string): Promise<void> {
  assertThereAndNotDeleting(
    await tx.$queryRaw<{ status: string }[]>`SELECT status::text AS status FROM semantic_models WHERE id = ${semanticModelId}::uuid FOR NO KEY UPDATE`,
    semanticModelId,
  );
}

/**
 * The same for a transaction that only adds a row which points at the model, a
 * run or an ontology: the lock of its foreign key, which waits for no change of the model.
 */
export async function holdModelUnlessDeleting(tx: Tx, semanticModelId: string): Promise<void> {
  assertThereAndNotDeleting(
    await tx.$queryRaw<{ status: string }[]>`SELECT status::text AS status FROM semantic_models WHERE id = ${semanticModelId}::uuid FOR KEY SHARE`,
    semanticModelId,
  );
}
