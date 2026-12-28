/**
 * The rows of elements that are out of the model (rejected ones, and waiting
 * regenerated versions) follow a rename too, so that accepting one later finds
 * what it names. Shared by the replace of one element (#620) and the import of
 * a workbook (#1262).
 */
import { Prisma, SemanticModelElement } from '@prisma/client';
import { chunked } from './element-batch';
import type { ElementProposal } from './element-document';
import { renameInFragment, type ReferenceRename } from './element-replace';

export type { ReferenceRename } from './element-replace';

type Tx = Prisma.TransactionClient;
type Obj = Record<string, unknown>;

/** Rows of fields and metrics that left the model with a dataset of this name, or were rejected in it. */
export async function childrenOutOfModel(tx: Tx, semanticModelId: string, dataset: string): Promise<SemanticModelElement[]> {
  const rows = await tx.semanticModelElement.findMany({
    where: {
      semanticModelId,
      inModel: false,
      OR: [
        { kind: 'field', key: { startsWith: `${dataset}.` } },
        { kind: 'metric', key: { startsWith: `${dataset}::` } },
      ],
    },
  });
  if (rows.length === 0) return [];
  // A dataset name can hold a dot: a child of `sales.eu` is not one of `sales`
  const longer = await tx.semanticModelElement.findMany({ where: { semanticModelId, kind: 'dataset', key: { startsWith: `${dataset}.` } } });
  return rows.filter((r) => r.kind !== 'field' || !longer.some((d) => r.key.startsWith(`${d.key}.`)));
}

export async function deleteRows(tx: Tx, semanticModelId: string, rows: readonly SemanticModelElement[]): Promise<void> {
  for (const ids of chunked(rows.map((r) => r.id))) {
    await tx.semanticModelElement.deleteMany({ where: { semanticModelId, id: { in: ids } } });
  }
}

/** A renamed dataset keeps its rejected fields and metrics; those of an earlier dataset with the new name go. */
export async function moveRejectedChildren(tx: Tx, semanticModelId: string, rename: { from: string; to: string }): Promise<void> {
  await deleteRows(tx, semanticModelId, await childrenOutOfModel(tx, semanticModelId, rename.to));
  for (const row of await childrenOutOfModel(tx, semanticModelId, rename.from)) {
    const key = rename.to + row.key.slice(rename.from.length);
    const proposal = row.proposal as unknown as ElementProposal | null;
    await tx.semanticModelElement.update({
      where: { id: row.id },
      data: { key, ...(proposal ? { proposal: { ...proposal, key, dataset: rename.to } as unknown as Prisma.InputJsonValue } : {}) },
    });
  }
}

/** Rejected relationships and waiting versions name datasets and fields too; accepting one later has to find them. */
export async function renameInProposals(tx: Tx, semanticModelId: string, rename: ReferenceRename): Promise<void> {
  const rows = await tx.semanticModelElement.findMany({ where: { semanticModelId, kind: { in: ['relationship', 'dataset'] } } });
  for (const row of rows) {
    const proposal = row.proposal as unknown as ElementProposal | null;
    if (!proposal?.fragment || (row.kind === 'dataset' && row.key !== rename.dataset.from)) continue;
    const fragment = JSON.parse(JSON.stringify(proposal.fragment)) as Obj;
    if (!renameInFragment(row.kind as 'relationship' | 'dataset', fragment, rename)) continue;
    await tx.semanticModelElement.update({ where: { id: row.id }, data: { proposal: { ...proposal, fragment } as unknown as Prisma.InputJsonValue } });
  }
}
