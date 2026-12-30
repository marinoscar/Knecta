/**
 * The deletion of evidence with what it belongs to (#1346). Evidence of a run
 * whose model does not exist (yet) hangs on the run alone, whose foreign key
 * is set null: whoever deletes such a run deletes its evidence first.
 */
import type { Prisma } from '@prisma/client';
import { DELETE_BATCH_ROWS, type RowTable } from '../../common/jobs/row-batches';

type EvidenceClient = Pick<Prisma.TransactionClient, 'semanticModelEvidenceClaim' | 'semanticModelEvidenceRead'>;

/** The two statements that delete the evidence of runs without a model; for a transaction, before the runs. */
export const runEvidenceDeletes = (client: EvidenceClient, run: Prisma.SemanticModelRunWhereInput) =>
  [
    client.semanticModelEvidenceClaim.deleteMany({ where: { semanticModelId: null, run } }),
    client.semanticModelEvidenceRead.deleteMany({ where: { semanticModelId: null, run } }),
  ] as const;

/** The two statements that delete the evidence whose run was deleted without it. */
export const ownerlessEvidenceDeletes = (client: EvidenceClient) => {
  const where = { semanticModelId: null, runId: null };
  return [client.semanticModelEvidenceClaim.deleteMany({ where }), client.semanticModelEvidenceRead.deleteMany({ where })] as const;
};

/** Of a model, also what one of its runs left without naming it. */
const ofModel = (semanticModelId: string) => ({ OR: [{ semanticModelId }, { semanticModelId: null, run: { semanticModelId } }] });

/** The evidence of a model that is being deleted; before its runs. */
export const MODEL_EVIDENCE_ROWS: readonly RowTable[] = [
  {
    count: (p, id) => p.semanticModelEvidenceClaim.count({ where: ofModel(id) }),
    ids: (p, id) => p.semanticModelEvidenceClaim.findMany({ where: ofModel(id), select: { id: true }, take: DELETE_BATCH_ROWS }),
    remove: (p, id) => p.semanticModelEvidenceClaim.deleteMany({ where: { id } }),
  },
  {
    count: (p, id) => p.semanticModelEvidenceRead.count({ where: ofModel(id) }),
    ids: (p, id) => p.semanticModelEvidenceRead.findMany({ where: ofModel(id), select: { id: true }, take: DELETE_BATCH_ROWS }),
    remove: (p, id) => p.semanticModelEvidenceRead.deleteMany({ where: { id } }),
  },
];
