import type { SemanticModelElement } from '@prisma/client';
import { ElementKind, summarizeFragment } from './element-document';

/** The element a "check again" returns: its row and the summary of its fragment (relationships and metrics). */
export function recheckedElement(row: SemanticModelElement, fragment: Record<string, any>, dataset: string | null = null) {
  return {
    id: row.id,
    kind: row.kind,
    key: row.key,
    name: typeof fragment.name === 'string' ? fragment.name : row.key,
    dataset,
    summary: summarizeFragment(row.kind as ElementKind, fragment),
    origin: row.origin,
    reviewStatus: row.reviewStatus,
    checkStatus: row.checkStatus,
    reasonCode: row.reasonCode,
    evidence: row.evidence,
    inModel: row.inModel,
    editedByUser: row.editedByUser,
    decidedByUserId: row.decidedByUserId,
    decidedAt: row.decidedAt,
    runId: row.runId,
    updatedAt: row.updatedAt,
  };
}
