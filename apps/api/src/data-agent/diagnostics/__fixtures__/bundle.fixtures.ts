/**
 * Fixtures of the diagnostic bundle specs (#516). Every string that must never
 * leave the deployment in a `shareable` bundle is listed in `PLANTED`; each is
 * distinctive, so finding one anywhere in the output is a leak.
 */
import type { BuildBundleInput, BundleTraceInput } from '../build-bundle';

export const NOW = new Date('2026-12-20T12:00:00.000Z');
const T0 = Date.parse('2026-12-20T11:00:00.000Z');

export const PLANTED = {
  /** Value-index value, multi-word. */
  city: 'Tijuana Norte',
  /** Value-index value, written in a different casing in the texts. */
  casing: 'Quetzalcoatl',
  /** Value-index value of two characters (only replaced between quotes, by design). */
  short: 'QZ',
  /** SQL string literal that is not in the value index. */
  sqlLiteral: 'Zanzibar Literal',
  /** SQL numeric literal. */
  sqlNumber: '987654',
  /** Text of a SQL comment. */
  comment: 'comentario secreto de Lucia',
  /** Result value (not in the value index) quoted by the answer. */
  resultName: 'Ximena Villarreal',
  /** Result figure quoted by the answer and result rows. */
  resultNumber: '4471882',
  /** Value inside an engine error text. */
  errorValue: 'Ocelotl Invalido',
  /** Evidence filter literal. */
  evidenceValue: 'Veracruz Filtrado',
  /** Value of an earlier answer, in "Recent messages". */
  previousValue: 'Hermosillo Anterior',
  feedbackComment: 'Rosalia Cisneros dice que esta mal',
  reviewNote: 'Nota de Beatriz Olmedo sobre el cliente',
  reviewLiteral: 'Colima Corregida',
  reasoning: 'Razonamiento sobre Puebla Secreta',
  thinking: 'Pensando en Merida Oculta',
  pythonCode: 'codigo_oaxaca_secreto',
};

/** What the caller passes as sensitive values: the value index only. */
export const SENSITIVE = [PLANTED.city, PLANTED.casing, PLANTED.short];

export const SQL_WITH_SECRETS =
  `SELECT "region", SUM(amount) AS total FROM sales.orders -- ${PLANTED.comment}\n` +
  `WHERE note = '${PLANTED.sqlLiteral}' AND amount > ${PLANTED.sqlNumber} /* ${PLANTED.comment} */\n` +
  `AND city IN ('${PLANTED.city}', '${PLANTED.short}') GROUP BY "region"`;

export const QUESTION = `Total revenue per region for ${PLANTED.city} and ${PLANTED.casing.toUpperCase()}`;

const at = (ms: number) => new Date(T0 + ms);

export function trace(partial: Partial<BundleTraceInput> & { phase: string }, i: number): BundleTraceInput {
  return {
    callIndex: i,
    purpose: partial.phase,
    provider: 'openai',
    model: 'gpt-4o',
    temperature: 0,
    reasoningEffort: null,
    structuredOutput: true,
    promptMessages: [],
    responseContent: '',
    toolCalls: null,
    promptTokens: 100,
    completionTokens: 20,
    totalTokens: 120,
    startedAt: at(i * 1000),
    completedAt: at(i * 1000 + 500),
    durationMs: 500,
    timeToFirstTokenMs: 100,
    error: null,
    reasoningSummary: null,
    ...partial,
  };
}

const sys = (content: string) => ({ role: 'system', content });
const human = (content: string) => ({ role: 'human', content });
const ai = (content: string) => ({ role: 'ai', content });

export const SCHEMA_TEXT = 'SCHEMA_MARKER column amount of type numeric';

/** One call of each kind, each carrying planted strings. */
export function allTraces(): BundleTraceInput[] {
  const rows = `[{"customer":"${PLANTED.resultName}","total":${PLANTED.resultNumber}}]`;
  const list: Array<Partial<BundleTraceInput> & { phase: string }> = [
    {
      phase: 'router',
      purpose: 'route',
      promptMessages: [sys(`You are the router. ${SCHEMA_TEXT}\n\n## Previous Conversation\nThis is the start of the conversation.`), human(QUESTION)],
      responseContent: JSON.stringify({ route: 'simple', query: { sql: SQL_WITH_SECRETS, filters: [`city = '${PLANTED.city}'`] } }),
      reasoningSummary: PLANTED.reasoning,
      toolCalls: [{ name: 'route_question', args: { anything: PLANTED.sqlLiteral } }],
    },
    {
      phase: 'planner',
      purpose: 'plan_generation',
      promptMessages: [sys(`Planner. ${SCHEMA_TEXT}\n\n\`\`\`sql\n${SQL_WITH_SECRETS}\n\`\`\``), human(QUESTION)],
      responseContent: JSON.stringify({ intent: `revenue of ${PLANTED.city}`, complexity: 'analytical' }),
    },
    {
      phase: 'sql_builder',
      purpose: 'query_generation',
      promptMessages: [sys(`Builder. ${SCHEMA_TEXT}`), human(`User question: "${QUESTION}"`)],
      responseContent: JSON.stringify({ queries: [{ stepId: 1, fullSql: SQL_WITH_SECRETS }] }),
    },
    {
      phase: 'validate',
      purpose: 'simple_query_repair',
      promptMessages: [
        sys('Router prompt.'),
        human(QUESTION),
        ai(`route: simple\nquery: ${JSON.stringify({ sql: SQL_WITH_SECRETS })}`),
        human(`The query was rejected by these checks:\n- dry run failed: invalid value "${PLANTED.errorValue}"`),
      ],
      responseContent: JSON.stringify({ sql: SQL_WITH_SECRETS }),
    },
    {
      phase: 'executor',
      stepId: 1,
      purpose: 'sql_repair_step_1',
      promptMessages: [sys('You are a SQL repair expert.'), human(`Error: bad value ${PLANTED.errorValue}\n${SQL_WITH_SECRETS}`)],
      responseContent: SQL_WITH_SECRETS,
      error: `provider said ${PLANTED.errorValue} is wrong`,
    },
    {
      phase: 'executor',
      stepId: 1,
      purpose: 'python_gen_step_1',
      promptMessages: [sys('You are a Python generator.'), human(`data: ${rows}`)],
      responseContent: `print('${PLANTED.pythonCode} ${PLANTED.resultName}')`,
      toolCalls: [{ name: 'run_python', args: { code: PLANTED.pythonCode } }],
    },
    { phase: 'verifier', purpose: 'verification', promptMessages: [sys(`Rows: ${rows}`)], responseContent: `${PLANTED.resultName} is ${PLANTED.resultNumber}` },
    { phase: 'explainer', purpose: 'explanation', promptMessages: [sys(`Explain ${rows}`)], responseContent: `Top is ${PLANTED.resultName}` },
    {
      phase: 'research_scope',
      purpose: 'research_brief',
      promptMessages: [sys(`Scope. ${SCHEMA_TEXT}`), human(`Question: ${QUESTION}`)],
      responseContent: JSON.stringify({ interpretation: `Revenue in ${PLANTED.casing.toLowerCase()}` }),
    },
    { phase: 'research_reflect', purpose: 'research_reflect', promptMessages: [sys(`Findings ${rows}`)], responseContent: PLANTED.resultName },
    { phase: 'research_report', purpose: 'research_report', promptMessages: [sys(`Write ${rows}`)], responseContent: PLANTED.resultName },
    { phase: 'some_new_phase', purpose: 'whatever', promptMessages: [sys(rows)], responseContent: PLANTED.resultName },
  ];
  return list.map((t, i) => trace(t, i + 1));
}

export function standardMetadata(): Record<string, any> {
  return {
    mode: 'standard',
    startedAt: T0,
    durationMs: 12_000,
    llmCallCount: 12,
    tokensUsed: { prompt: 1200, completion: 240, total: 1440 },
    datasetsUsed: ['orders'],
    routing: { fastPath: true, tier: 'simple', route: 'simple', escalated: false, repairs: 1, violations: ['declared join check'] },
    diagnostics: {
      context: { schemaVersion: 1, commit: 'abc1234', mode: 'standard', provider: 'openai', modelsByPhase: {}, settings: { dataAgent: {}, agentConfig: null } },
      signals: [{ code: 'repair_used', phase: 'validate', stepId: 1 }, { code: 'llm_retry', count: 2 }],
    },
    plan: {
      complexity: 'simple',
      intent: `Revenue of ${PLANTED.city}`,
      metrics: ['revenue'],
      dimensions: ['region'],
      timeWindow: null,
      filters: [`city = '${PLANTED.city}'`],
      grain: 'region',
      confidenceLevel: 'high',
      shouldClarify: false,
      ambiguities: [{ question: 'Which revenue?', assumption: 'gross' }],
      acceptanceChecks: ['one row per region'],
      steps: [{ id: 1, description: 'Total per region', strategy: 'sql' }],
    },
    discovery: { retrievalMode: 'hybrid', joinStatus: 'ok', trimmed: false, matchedDatasets: [{ name: 'orders', score: 0.5 }], warnings: [] },
    joinPlan: { version: 2, relevantDatasets: [{ name: 'orders', source: 'sales.orders', yaml: 'x' }], notes: '', joinPaths: [], steps: [] },
    stepResults: [
      {
        stepId: 1,
        description: 'Total per region',
        strategy: 'sql',
        sqlResult: {
          rowCount: 1,
          columns: ['region', 'total'],
          data: `| ${PLANTED.resultName} | ${PLANTED.resultNumber} |`,
          rows: [[PLANTED.resultName, Number(PLANTED.resultNumber)]],
        },
        pythonResult: { stdout: `${PLANTED.resultName} ${PLANTED.resultNumber}`, charts: [PLANTED.resultName] },
        chartSpec: { type: 'bar', categories: [PLANTED.resultName], series: [{ name: 'total', data: [Number(PLANTED.resultNumber)] }] },
        reconcile: { sql: SQL_WITH_SECRETS, columns: ['total'], row: [Number(PLANTED.resultNumber)] },
        emptyResultProbe: {
          outcome: 'repaired',
          filters: 1,
          unmatched: ['orders.city'],
          repaired: true,
          unparsed: 0,
          overCap: 0,
          probeErrors: [],
          changes: [{ column: 'orders.city', operator: '=', from: PLANTED.resultName, to: PLANTED.resultName }],
          originalSql: SQL_WITH_SECRETS,
          repairedSql: SQL_WITH_SECRETS,
        },
      },
    ],
    executedQueries: [
      { id: 'q1', stepId: 1, kind: 'answer', origin: 'model', engine: 'warehouse', dialect: 'postgresql', sql: SQL_WITH_SECRETS, rowCount: 1, durationMs: 40 },
    ],
    toolCalls: [
      { phase: 'executor', stepId: 1, name: 'query_database', args: { sql: SQL_WITH_SECRETS }, result: `1 rows\n${PLANTED.resultName}` },
      { phase: 'executor', stepId: 1, name: 'run_python', args: { code: PLANTED.pythonCode }, result: PLANTED.resultName },
      { phase: 'executor', stepId: 1, name: 'mystery_tool', args: { q: PLANTED.sqlLiteral }, result: PLANTED.resultName },
    ],
    verificationReport: {
      status: 'passed',
      passed: true,
      checks: [{ name: 'row_count', passed: true, outcome: 'ok', source: 'code', message: 'Step 1: 1 row(s) returned.' }],
    },
    evidence: {
      source: 'parsed_sql',
      datasets: ['orders'],
      columns: ['orders.city'],
      joins: [],
      metrics: [{ name: 'revenue', usage: 'verbatim', expression: `SUM(CASE WHEN note = '${PLANTED.sqlLiteral}' THEN amount END)` }],
      filters: [{ column: 'orders.city', operator: '=', value: `'${PLANTED.evidenceValue}'` }],
      checks: [{ name: 'row_count (step 1)', outcome: 'ok', detail: 'Step 1: 1 row(s) returned.' }],
      caveats: [],
    },
    caveats: ['Step 1: the generated SQL failed and was repaired automatically before it ran.'],
    activity: [
      { type: 'activity', phase: 'router', kind: 'llm_sent', atMs: 10, detail: { callIndex: 1 } },
      { type: 'activity', phase: 'router', kind: 'llm_thinking', atMs: 20, detail: { callIndex: 1, text: PLANTED.thinking } },
    ],
  };
}

/** A reviewer's diagnosis with a note and literals that must not leave (DIAG2.3). */
export const REVIEW = {
  rootCause: 'wrong_filter_or_date',
  expectedOutcome: 'answer',
  expectedDatasets: ['orders', 'customers'],
  expectedConcepts: ['Customer'],
  correctedSql:
    `SELECT "region", SUM(amount) FROM sales.orders -- ${PLANTED.comment}\n` +
    `WHERE state = '${PLANTED.reviewLiteral}' AND amount > ${PLANTED.sqlNumber}`,
  note: PLANTED.reviewNote,
  keepTraces: true,
  updatedAt: at(6000),
};

export function inputFor(
  metadata: unknown,
  overrides: Partial<BuildBundleInput> & { status?: string; content?: string } = {},
): BuildBundleInput {
  const { status, content, ...rest } = overrides;
  return {
    message: {
      id: 'msg-1',
      chatId: 'chat-1',
      role: 'assistant',
      content: content ?? `The top customer is ${PLANTED.resultName} with ${PLANTED.resultNumber}.`,
      metadata,
      status: status ?? 'complete',
      createdAt: at(0),
    },
    chat: { id: 'chat-1', ontologyId: 'onto-1', ownerId: 'user-1', benchmarkId: null },
    question: { id: 'msg-0', content: QUESTION, createdAt: at(0) },
    traces: allTraces(),
    feedback: [{ id: 'fb-1', userId: 'user-1', rating: 'down', reason: 'wrong_numbers', comment: PLANTED.feedbackComment, createdAt: at(5000) }],
    review: REVIEW,
    prices: null,
    now: NOW,
    ...rest,
  };
}

export const standardInput = () => inputFor(standardMetadata());

export function researchInput(): BuildBundleInput {
  const meta = standardMetadata();
  meta.mode = 'deep_research';
  meta.research = {
    scopeOutcome: 'briefed',
    brief: {
      interpretation: `Why revenue fell in ${PLANTED.city}`,
      population: 'orders',
      timeScope: null,
      concepts: [{ name: 'Order', role: 'entity', status: 'full', source: 'search', definition: 'An order' }],
      noData: [],
      assumptions: ['gross revenue'],
      alternatives: [],
      subQuestions: [{ id: 'sq1', text: `Revenue in ${PLANTED.city}`, purpose: 'baseline', dependsOn: [], concepts: ['Order'] }],
      toolCalls: 2,
    },
    located: [{ subQuestionId: 'sq2', datasets: ['orders'], metrics: ['revenue'], joinStatus: 'single', warnings: [] }],
    reflections: [{ afterSubQuestionIds: ['sq1'], decision: 'add', reason: `${PLANTED.resultName} stands out`, added: ['sq2'], dropped: [], refused: [] }],
    report: {
      stoppedBy: null,
      writer: 'model',
      findings: [
        {
          id: 'f1',
          subQuestionId: 'sq1',
          status: 'confirmed',
          statement: `${PLANTED.resultName} leads with ${PLANTED.resultNumber}`,
          columns: ['customer'],
          rowCount: 1,
          chart: { type: 'bar', categories: [PLANTED.resultName] },
          evidence: {
            filters: [{ column: 'orders.city', operator: '=', value: PLANTED.evidenceValue }],
            checks: [{ name: 'total_check', outcome: 'ok', detail: 'the groups add up' }],
          },
        },
      ],
      unanswered: [{ what: `Why ${PLANTED.resultName} bought less`, reason: 'no_data_yet' }],
      assumptions: ['gross revenue'],
      outsideContext: `${PLANTED.resultName} made the news`,
    },
    corroboration: [{ subQuestionId: 'sq1', status: 'confirmed', totalCheck: { outcome: 'ok', detail: 'add up' } }],
    budget: { costUsd: 0.1, costKnown: true },
    limits: { maxQueries: 20 },
  };
  return inputFor(meta);
}

export function cannotAnswerInput(): BuildBundleInput {
  const meta = standardMetadata();
  meta.cannotAnswer = {
    reason: 'no_matching_data',
    detail: `engine said ${PLANTED.errorValue}`,
    missingDatasets: ['salaries'],
    missingJoins: [],
    missingConcepts: [`salary in ${PLANTED.city}`],
    concepts: [{ name: 'Salary', displayName: 'Salary' }],
  };
  return inputFor(meta, { content: `I cannot answer this; ${PLANTED.resultName} has no salary.` });
}

export function clarificationInput(): BuildBundleInput {
  const meta = {
    plan: { complexity: 'simple', shouldClarify: true, clarificationQuestions: [] },
    clarificationQuestions: [
      {
        question: `Which revenue for ${PLANTED.city}?`,
        assumption: `gross, note '${PLANTED.sqlLiteral}'`,
        options: [{ label: 'Gross', interpretation: `gross revenue of ${PLANTED.casing}` }],
      },
    ],
    routing: { tier: 'simple', route: 'clarify', ambiguousDate: { checked: true, clarified: true, candidates: ['orders.order_date'] } },
  };
  return inputFor(meta, {
    status: 'clarification_needed',
    content: `Which revenue do you mean for ${PLANTED.city}?`,
    traces: allTraces().slice(0, 1),
    feedback: [],
  });
}

export function failedInput(): BuildBundleInput {
  const meta = {
    error: `column does not accept "${PLANTED.errorValue}" (syntax error)`,
    failedPhase: 'executor',
    llmCallCount: 2,
    stepResults: [
      { stepId: 1, description: 'Total', strategy: 'sql', failedStage: 'execute', error: `invalid input value ${PLANTED.errorValue}` },
    ],
    executedQueries: [
      { id: 'q1', stepId: 1, kind: 'answer', engine: 'warehouse', dialect: 'postgresql', sql: SQL_WITH_SECRETS, error: PLANTED.errorValue },
    ],
    caveats: [`Step 1 error: invalid ${PLANTED.errorValue}`],
  };
  return inputFor(meta, { status: 'failed', content: `Error: ${PLANTED.errorValue}`, traces: allTraces().slice(0, 3) });
}

export const ALL_FIXTURES: Array<[string, () => BuildBundleInput]> = [
  ['Standard data answer', standardInput],
  ['Deep research answer', researchInput],
  ['cannot_answer', cannotAnswerInput],
  ['clarification', clarificationInput],
  ['failed run', failedInput],
];
