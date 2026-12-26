import { DELETE_BATCH_ROWS, type RowTable } from '../common/jobs/row-batches';
import type { HistorySubject } from './change-types';

/** A full copy or a context text can hold megabytes: fewer per transaction. */
export const LARGE_ROW_BATCH = 50;

/**
 * The history of a subject that is being deleted, in the order of deletion:
 * items and full copies go before their version, so its cascade is empty
 * (#1163). `subject` makes the filter from the id of the owner.
 */
const historyRows = (subject: (ownerId: string) => HistorySubject): readonly RowTable[] => {
  return [
    {
      count: (p, ownerId) => p.changeItem.count({ where: { version: subject(ownerId) } }),
      ids: (p, ownerId) => p.changeItem.findMany({ where: { version: subject(ownerId) }, select: { id: true }, take: DELETE_BATCH_ROWS }),
      remove: (p, id) => p.changeItem.deleteMany({ where: { id } }),
    },
    {
      count: (p, ownerId) => p.changeSnapshot.count({ where: { version: subject(ownerId) } }),
      ids: async (p, ownerId) =>
        (await p.changeSnapshot.findMany({ where: { version: subject(ownerId) }, select: { versionId: true }, take: LARGE_ROW_BATCH })).map((s) => ({
          id: s.versionId,
        })),
      remove: (p, versionId) => p.changeSnapshot.deleteMany({ where: { versionId } }),
    },
    {
      count: (p, ownerId) => p.changeVersion.count({ where: subject(ownerId) }),
      ids: (p, ownerId) => p.changeVersion.findMany({ where: subject(ownerId), select: { id: true }, take: DELETE_BATCH_ROWS }),
      remove: (p, id) => p.changeVersion.deleteMany({ where: { id } }),
    },
  ];
};

export const MODEL_HISTORY_ROWS: readonly RowTable[] = [
  ...historyRows((semanticModelId) => ({ semanticModelId })),
  {
    count: (p, semanticModelId) => p.changeBlob.count({ where: { semanticModelId } }),
    ids: (p, semanticModelId) => p.changeBlob.findMany({ where: { semanticModelId }, select: { id: true }, take: LARGE_ROW_BATCH }),
    remove: (p, id) => p.changeBlob.deleteMany({ where: { id } }),
  },
];

export const BUSINESS_HISTORY_ROWS: readonly RowTable[] = historyRows((ontologyId) => ({ ontologyId }));
