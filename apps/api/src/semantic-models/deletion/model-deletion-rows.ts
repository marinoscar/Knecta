/**
 * Deletes the rows of a semantic model that is being deleted, in batches
 * (#826). It deletes, and creates or changes nothing.
 */
import { MODEL_HISTORY_ROWS } from '../../change-history/history-rows';
import { countRows, DELETE_BATCH_ROWS, deleteRows, type DeleteHooks, type RowTable } from '../../common/jobs/row-batches';
import type { PrismaService } from '../../prisma/prisma.service';
import { MODEL_EVIDENCE_ROWS } from '../evidence/evidence-rows';
import type { ModelDeletionStepKey } from './model-deletion-steps';

/** Traces hold whole prompts: fewer per transaction. */
export const TRACE_BATCH_ROWS = 200;
/** A run or a part can hold megabytes of context. */
export const CONTEXT_BATCH_ROWS = 50;

const page = (semanticModelId: string, take: number) => ({ where: { semanticModelId }, select: { id: true }, take }) as const;

const ofRuns = (semanticModelId: string) => ({ semanticModelRun: { semanticModelId } });

const partsOf = (semanticModelId: string) => ({ OR: [{ semanticModelId }, { stagedModelId: semanticModelId }] });

/** What each step deletes. Traces and evidence go before their run, so that the cascade of a run is empty. */
const ROWS: Partial<Record<ModelDeletionStepKey, readonly RowTable[]>> = {
  delete_review: [
    {
      count: (p, semanticModelId) => p.semanticModelElement.count({ where: { semanticModelId } }),
      ids: (p, semanticModelId) => p.semanticModelElement.findMany(page(semanticModelId, DELETE_BATCH_ROWS)),
      remove: (p, id) => p.semanticModelElement.deleteMany({ where: { id } }),
    },
    ...MODEL_HISTORY_ROWS,
  ],
  delete_runs: [
    ...MODEL_EVIDENCE_ROWS,
    {
      count: (p, semanticModelId) => p.llmTrace.count({ where: ofRuns(semanticModelId) }),
      ids: (p, semanticModelId) => p.llmTrace.findMany({ where: ofRuns(semanticModelId), select: { id: true }, take: TRACE_BATCH_ROWS }),
      remove: (p, id) => p.llmTrace.deleteMany({ where: { id } }),
    },
    {
      count: (p, semanticModelId) => p.semanticModelRun.count({ where: { semanticModelId } }),
      ids: (p, semanticModelId) => p.semanticModelRun.findMany(page(semanticModelId, CONTEXT_BATCH_ROWS)),
      remove: (p, id) => p.semanticModelRun.deleteMany({ where: { id } }),
    },
    // Excel jobs (#1260); their files and reports go with them
    {
      count: (p, semanticModelId) => p.excelJob.count({ where: { semanticModelId } }),
      ids: (p, semanticModelId) => p.excelJob.findMany(page(semanticModelId, CONTEXT_BATCH_ROWS)),
      remove: (p, id) => p.excelJob.deleteMany({ where: { id } }),
    },
    // Of suggestions and drafts
    {
      count: (p, semanticModelId) => p.llmTrace.count({ where: { semanticModelId } }),
      ids: (p, semanticModelId) => p.llmTrace.findMany(page(semanticModelId, TRACE_BATCH_ROWS)),
      remove: (p, id) => p.llmTrace.deleteMany({ where: { id } }),
    },
  ],
  // The parts of the context and the uploads that wait to be saved. The sources are a handful, and go with the row of the model
  delete_model: [
    {
      count: (p, semanticModelId) => p.semanticModelContextPart.count({ where: partsOf(semanticModelId) }),
      ids: (p, semanticModelId) => p.semanticModelContextPart.findMany({ where: partsOf(semanticModelId), select: { id: true }, take: CONTEXT_BATCH_ROWS }),
      remove: (p, id) => p.semanticModelContextPart.deleteMany({ where: { id } }),
    },
  ],
};

export const countStepRows = (prisma: PrismaService, key: ModelDeletionStepKey, semanticModelId: string): Promise<number> =>
  countRows(ROWS[key] ?? [], prisma, semanticModelId);

export const deleteStepRows = (prisma: PrismaService, key: ModelDeletionStepKey, semanticModelId: string, hooks: DeleteHooks): Promise<void> =>
  deleteRows(ROWS[key] ?? [], prisma, semanticModelId, hooks);
