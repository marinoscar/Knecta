// A Deep research run and its stored message (DA4.16), shaped as the API sends them.
import type {
  DataAgentStreamEvent,
  DataChatMessage,
  Evidence,
  MessageResearchMetadata,
  ResearchBrief,
  ResearchFinding,
  ResearchReport,
  SharedChatMessage,
} from '../../types';

export const evidence: Evidence = {
  concepts: [{ name: 'maintenance_cost', definition: 'Approved labour and parts cost of a work order', rulesApplied: [] }],
  path: ['Work order is performed on Asset'],
  mappings: [{ concept: 'maintenance_cost', dataset: 'work_orders', fields: ['cost'] }],
  metrics: [],
  datasets: ['work_orders', 'assets'],
  columns: ['work_orders.cost', 'assets.region'],
  joins: [{ relationship: 'work_order_asset', from: 'work_orders', to: 'assets', on: 'work_orders.asset_id = assets.id' }],
  filters: [],
  timeWindow: 'Q3 2026',
  grain: 'region',
  queries: [{ queryId: 'q2', sql: 'SELECT 1', engine: 'warehouse', rowCount: 4, truncated: false, executedAt: '2026-12-21T10:00:00Z' }],
  checks: [{ name: 'total_check', outcome: 'ok' }],
  caveats: [],
  source: 'parsed_sql',
};

export const brief: ResearchBrief = {
  interpretation: 'Explain the Q3 rise in maintenance cost and rank where to act',
  concepts: [
    { name: 'maintenance_cost', displayName: 'Maintenance cost', role: 'measure', status: 'full', definition: null, source: 'business_model' },
    { name: 'work_order', displayName: 'Work order', role: 'entity', status: 'partial', definition: null, source: 'business_model' },
    { name: 'contract_rate', displayName: 'Contract rate', role: 'attribute', status: 'none', definition: null, source: 'business_model' },
  ],
  population: null,
  timeScope: 'Q3 2026 against Q2 2026',
  subQuestions: [
    { id: 'sq1', text: 'How much did cost rise?', purpose: 'Size', dependsOn: [], concepts: ['maintenance_cost'] },
    { id: 'sq2', text: 'Which regions drive the rise?', purpose: 'Where', dependsOn: ['sq1'], concepts: ['maintenance_cost'] },
    { id: 'sq3', text: 'Which contractors?', purpose: 'Who', dependsOn: [], concepts: ['contract_rate'] },
  ],
  noData: ['Contract rate'],
  assumptions: ['Cost means approved work order cost'],
  dropped: { concepts: 0, subQuestions: 0 },
  toolCalls: 4,
};

export const finding1: ResearchFinding = {
  id: 'f1',
  subQuestionId: 'sq1',
  statement: 'Maintenance cost rose 18% in Q3.',
  status: 'confirmed',
  primary: true,
  columns: ['quarter', 'cost'],
  rowCount: 2,
  truncated: false,
  evidence,
};

export const finding2: ResearchFinding = {
  id: 'f2',
  subQuestionId: 'sq2',
  statement: 'Permian accounts for 61% of the increase.',
  status: 'inconclusive',
  reason: 'The regional deltas do not add up to the total',
  primary: false,
  columns: ['region', 'delta'],
  rowCount: 4,
  truncated: false,
  evidence,
};

export const report: ResearchReport = {
  answer:
    '> Stopped at your request.\n\nMaintenance cost rose 18% in Q3, mostly in Permian.\n\n## What we found\n\n[f1] Rose 18%.\n\n## What we could not answer\n\n- Contractors: no data yet.\n\n## Assumptions\n\n- Cost means approved work order cost',
  findings: [finding1, finding2],
  unanswered: [{ what: 'Which contractors?', reason: 'The concept "Contract rate" has no data mapped yet' }],
  assumptions: ['Cost means approved work order cost'],
  stoppedBy: 'user',
  totals: { subQuestions: 2, plannedSubQuestions: 3, queries: 5, llmCalls: 12, durationMs: 130000, costUsd: 0.41, costKnown: true },
  writer: 'model',
  slots: { placed: 3, unknown: 0 },
  outsideContext: null,
};

export const research: MessageResearchMetadata = {
  brief,
  located: [],
  report,
  reflections: [],
  limits: {
    maxSubQuestions: 8,
    maxQueries: 20,
    maxLlmCalls: 40,
    maxConceptToolCalls: 15,
    maxDurationSeconds: 300,
    budgetUsd: 2,
    intermediateRowCap: 10000,
  },
  scopeOutcome: 'brief',
};

export const researchMessage: DataChatMessage = {
  id: 'a-1',
  chatId: 'chat-1',
  role: 'assistant',
  content: report.answer,
  status: 'complete',
  createdAt: '2026-12-21T10:00:00Z',
  metadata: {
    mode: 'deep_research',
    research,
    caveats: ['The run stopped before the contractors were checked.'],
    durationMs: 130000,
    executedQueries: [
      { id: 'q1', stepId: 1, subQuestionId: 'sq1', findingId: 'f1', kind: 'answer', origin: 'model', engine: 'warehouse', dialect: 'postgres', sql: 'SELECT 1', runnableOnSource: true, rowCount: 2, truncated: false, durationMs: 10, executedAt: '2026-12-21T10:00:00Z' },
      { id: 'q2', stepId: 1, subQuestionId: 'sq2', findingId: 'f2', kind: 'answer', origin: 'model', engine: 'warehouse', dialect: 'postgres', sql: 'SELECT 2', runnableOnSource: true, rowCount: 4, truncated: false, durationMs: 10, executedAt: '2026-12-21T10:00:01Z' },
      { id: 'q3', stepId: null, subQuestionId: 'sq2', findingId: 'f2', kind: 'corroboration', origin: 'code', engine: 'warehouse', dialect: 'postgres', sql: 'SELECT 3', runnableOnSource: true, rowCount: 1, truncated: false, durationMs: 10, executedAt: '2026-12-21T10:00:02Z' },
    ],
  },
};

/** The same message as the share route returns it: no ids, no corroboration detail. */
export const sharedResearchMessage: SharedChatMessage = {
  role: 'assistant',
  content: report.answer,
  status: 'complete',
  createdAt: '2026-12-21T10:00:00Z',
  metadata: {
    mode: 'deep_research',
    caveats: ['The run stopped before the contractors were checked.'],
    durationMs: 130000,
    research: {
      brief: {
        interpretation: brief.interpretation,
        concepts: brief.concepts,
        subQuestions: brief.subQuestions.map((s) => ({ text: s.text, purpose: s.purpose })),
        noData: brief.noData,
      },
      report: {
        answer: report.answer,
        findings: report.findings.map(({ id: _id, subQuestionId: _sq, evidence: ev, ...rest }) => ({ ...rest, evidence: { ...ev, queries: undefined, verifiedQuery: undefined } })),
        unanswered: report.unanswered,
        assumptions: report.assumptions,
        stoppedBy: report.stoppedBy,
        writer: 'model',
        outsideContext: null,
      },
    },
  },
};

const t0 = 1_700_000_000_000;

/** Stream events of a run in progress: brief, one finished sub-question, one running. */
export const runningEvents: DataAgentStreamEvent[] = [
  { type: 'message_start', receivedAt: t0, clientMessageId: 'a-1' },
  { type: 'phase_start', phase: 'research_scope', receivedAt: t0 + 100, clientMessageId: 'a-1' },
  { type: 'phase_complete', phase: 'research_scope', receivedAt: t0 + 12_000, clientMessageId: 'a-1' },
  { type: 'research_brief', brief, receivedAt: t0 + 12_100, clientMessageId: 'a-1' },
  { type: 'sub_question_start', subQuestionId: 'sq1', text: 'How much did cost rise?', index: 1, total: 3, receivedAt: t0 + 12_200, clientMessageId: 'a-1' },
  { type: 'tool_end', name: 'query_database', subQuestionId: 'sq1', queryId: 'q1', receivedAt: t0 + 20_000, clientMessageId: 'a-1' },
  {
    type: 'sub_question_complete',
    subQuestionId: 'sq1',
    findingId: 'f1',
    status: 'confirmed',
    durationMs: 21_000,
    queries: 1,
    budget: { subQuestions: 1, maxSubQuestions: 8, queries: 1, maxQueries: 20, llmCalls: 4, maxLlmCalls: 40, elapsedSeconds: 33, costUsd: null, costKnown: false },
    receivedAt: t0 + 33_000,
    clientMessageId: 'a-1',
  },
  { type: 'sub_question_start', subQuestionId: 'sq2', text: 'Which regions drive the rise?', index: 2, total: 3, receivedAt: t0 + 33_100, clientMessageId: 'a-1' },
];
