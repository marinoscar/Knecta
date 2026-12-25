// A Deep research message whose sub-questions ran the investigation loop
// (#860), in the shapes of docs/specs/DATA_AGENT_RESEARCH.md section 11. Invented data.
import type { DataChatMessage, ExecutedQuery, SharedChatMessage } from '../../types';
import { brief, research, researchMessage, sharedResearchMessage } from './researchMessage';

export const PROBE_SQL = "SELECT DISTINCT region\nFROM assets\nWHERE region ILIKE 'perm%'";
export const PROBE_PURPOSE = 'Check how <b>Permian</b> is written';

const probe = (over: Partial<ExecutedQuery>): ExecutedQuery => ({
  id: 'q4', stepId: null, subQuestionId: 'sq2', findingId: 'f2', kind: 'exploration', origin: 'model', engine: 'warehouse', dialect: 'postgres',
  sql: PROBE_SQL, purpose: PROBE_PURPOSE, runnableOnSource: true, rowCount: 37, truncated: false, durationMs: 40, executedAt: '2026-12-21T10:00:03Z', ...over,
});

export const investigatedMessage: DataChatMessage = {
  ...researchMessage,
  metadata: {
    ...researchMessage.metadata,
    research: {
      ...research,
      brief,
      subQuestions: [
        { subQuestionId: 'sq1', investigation: { mode: 'tools', toolCalls: 1, retrieves: 0, probes: 0, submits: 1, rejected: [] } },
        {
          subQuestionId: 'sq2',
          investigation: { mode: 'tools', toolCalls: 7, retrieves: 1, probes: 2, submits: 4, rejected: [{ code: 'join_not_declared' }, { code: 'dry_run_failed' }, { code: 'join_not_declared' }] },
        },
        { subQuestionId: 'sq3', investigation: { mode: 'tools', toolCalls: 3, retrieves: 1, probes: 1, submits: 1, rejected: [{ code: 'a_new_code' }] } },
      ],
    },
    executedQueries: [
      ...researchMessage.metadata!.executedQueries!,
      probe({}),
      // Rejected after it reached the warehouse: no purpose; tied by its sub-question only
      probe({ id: 'q5', findingId: null, purpose: undefined, sql: 'SELECT region FROM regions', rowCount: null, error: 'The query failed: unknown column' }),
      // Its sub-question has no finding in the report
      probe({ id: 'q6', subQuestionId: 'sq3', findingId: null, purpose: 'Look for contract rates', sql: 'SELECT COUNT(*) FROM contracts', rowCount: 1 }),
    ],
  },
};

export const sharedInvestigatedMessage: SharedChatMessage = {
  ...sharedResearchMessage,
  metadata: {
    ...sharedResearchMessage.metadata,
    executedQueries: investigatedMessage.metadata!.executedQueries!.map(({ sql, kind, origin, rowCount, purpose }) => ({ sql, kind, origin, rowCount, ...(purpose ? { purpose } : {}) })),
  },
};
