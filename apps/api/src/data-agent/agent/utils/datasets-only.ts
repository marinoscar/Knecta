import type { DatasetsOnlyEvent } from '../../../semantic-models/sources/dataset-statement-discovery';
import type { DatasetsOnlyOutcome } from '../evidence/types';

const MAX_NAMES = 20;

/**
 * Adds up what the datasets-only guard (#736) said of each statement of one
 * answer, for `metadata.guards.datasetsOnly`. The check itself runs where a
 * statement is sent (`withQueryDatasets`); this only counts.
 */
export function datasetsOnlyRecorder(): { record: (event: DatasetsOnlyEvent) => void; outcome: () => DatasetsOnlyOutcome | null } {
  const total: DatasetsOnlyOutcome = { checked: true, statements: 0, refusedStatements: 0, refused: [], inconclusive: 0 };
  return {
    record: ({ status, relations }) => {
      total.statements += 1;
      if (status === 'inconclusive') {
        total.inconclusive += 1;
        total.checked = false;
      }
      if (status !== 'refused') return;
      total.refusedStatements += 1;
      for (const name of relations) if (total.refused.length < MAX_NAMES && !total.refused.includes(name)) total.refused.push(name);
    },
    outcome: () => (total.statements > 0 ? { ...total, refused: [...total.refused] } : null),
  };
}
