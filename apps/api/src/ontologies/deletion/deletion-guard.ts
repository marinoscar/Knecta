/**
 * What keeps other writers away from an ontology that is being deleted (#747).
 * Pure helpers without a Nest dependency on the deletion itself, so every
 * writer can import them.
 */
import { ConflictException, HttpException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { itemNotFound } from '../../access/access-items';

/** Body code of the 409 of a write, a build or a second deletion of an ontology that is being deleted. */
export const ONTOLOGY_DELETING = 'ONTOLOGY_DELETING';

export const ontologyDeleting = (): ConflictException =>
  new ConflictException({ code: ONTOLOGY_DELETING, message: 'The ontology is being deleted' });

export const isOntologyDeleting = (error: unknown): boolean =>
  error instanceof HttpException && (error.getResponse() as { code?: unknown } | null)?.code === ONTOLOGY_DELETING;

/** 409 `ONTOLOGY_DELETING`: the check of a request, before any work. */
export function assertNotDeleting(ontology: { status?: string | null }): void {
  if (ontology.status === 'deleting') throw ontologyDeleting();
}

/**
 * The same check inside the transaction of a write. The row stays locked in
 * SHARE mode until the commit, and the claim of a deletion takes NO KEY UPDATE:
 * either the write commits first and the deletion finds its rows, or the write
 * reads `deleting` and stops. 404 when the ontology is gone already. SHARE does not block another write.
 */
export async function lockUnlessDeleting(tx: Pick<Prisma.TransactionClient, '$queryRaw'>, ontologyId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ status: string }[]>`SELECT status::text AS status FROM ontologies WHERE id = ${ontologyId}::uuid FOR SHARE`;
  if (rows?.length === 0) throw itemNotFound('ontology', ontologyId);
  assertNotDeleting(rows?.[0] ?? {});
}
