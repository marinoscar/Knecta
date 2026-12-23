/**
 * The blocks `redactBundle` cuts out of stored prompts are found by their
 * headings. These specs build the prompts with the real prompt builders, so a
 * renamed heading fails here instead of leaking.
 */
import { buildConversationContext } from '../agent/conversation/conversation-context';
import { buildPlannerPrompt } from '../agent/prompts/planner.prompt';
import { buildPlannerEscalationSection, buildRouterPrompt } from '../agent/prompts/router.prompt';
import { buildSqlBuilderPrompt } from '../agent/prompts/sql-builder.prompt';
import { buildResearchBriefPrompt, buildResearchScopePrompt } from '../agent/research/prompts/scope.prompt';
import { buildExecutorRepairPrompt } from '../agent/prompts/executor.prompt';
import { fillStepRefs, placeholderError } from '../agent/sql/step-values';
import { isRedacted } from './bundle.types';
import { buildBundle } from './build-bundle';
import { classifyError } from './error-info';
import { redactBundle, redactSqlLiterals } from './redact';
import { inputFor, trace } from './__fixtures__/bundle.fixtures';

/** Not in the value index: only cutting the block removes these. */
const STORED = 'StoredValueMazatlan';
const EARLIER = 'EarlierAnswerCuliacan';
const EXAMPLE = 'DuplicateRowSaltillo';
const SQL_LITERAL = 'PreviousSqlTepic';

const values = {
  matches: [{ phrase: 'north', dataset: 'orders', field: 'region', value: STORED, matchType: 'fuzzy' as const }],
  fieldValues: [{ dataset: 'orders', field: 'region', values: [STORED] }],
};
const semanticContext = { metrics: [], modelContext: null, values } as any;
const datasets = [{ name: 'orders', description: 'SCHEMA_MARKER', source: 'sales.orders', yaml: 'name: orders' }] as any;

const previousTurn = {
  version: 1,
  question: 'Total by region',
  datasets: ['orders'],
  relationshipsUsed: [],
  metrics: ['revenue'],
  metricDefinitions: [],
  filters: [`region = '${SQL_LITERAL}'`],
  timeWindow: null,
  grain: null,
  sql: [`SELECT 1 FROM sales.orders WHERE region = '${SQL_LITERAL}'`],
  resultShape: { columns: ['region'], rowCount: 1 },
  assumptions: [],
};

const context = (withData: boolean) =>
  buildConversationContext(
    [
      { role: 'user', content: 'Total by region', status: 'complete' },
      {
        role: 'assistant',
        content: `The leader is ${EARLIER}.`,
        status: 'complete',
        metadata: withData ? { turnSummary: previousTurn } : {},
      },
    ] as any,
    6000,
  ).text;

const share = (content: string, phase: string) => {
  const full = buildBundle(inputFor({}, { traces: [trace({ phase, promptMessages: [{ role: 'system', content }] }, 1)] }));
  const calls = redactBundle(full, { sensitiveValues: [] }).llmCalls as any[];
  const out = calls[0].promptMessages[0].content;
  if (isRedacted(out)) throw new Error(`whole prompt redacted: ${out.reason}`);
  return out as string;
};

const expectClean = (prompt: string, phase: string, planted: string[]) => {
  for (const p of planted) expect(prompt).toContain(p);
  const out = share(prompt, phase);
  for (const p of planted) expect(out).not.toContain(p);
  return out;
};

const routerPrompt = (conversationContext: string) =>
  buildRouterPrompt({
    databaseType: 'postgresql',
    clarificationRound: 0,
    datasets,
    otherDatasetNames: [],
    relationships: [],
    semanticContext,
    verifiedExamples: [],
    userPreferences: [],
    previousTurn: previousTurn as any,
    conversationContext,
  } as any);

const plannerPrompt = (conversationContext: string) =>
  buildPlannerPrompt(conversationContext, ['orders'], datasets, [], 0, false, semanticContext, 'postgresql', [], []);

const sqlPrompt = (diagnosis: string | null) =>
  buildSqlBuilderPrompt(
    { steps: [{ id: 1, description: 'Total', strategy: 'sql', datasets: ['orders'] }], filters: [], metrics: [], dimensions: [] } as any,
    { relevantDatasets: datasets, joinPaths: [], notes: '' } as any,
    'postgresql',
    diagnosis,
    false,
    semanticContext,
  );

describe('redaction of the blocks real prompt builders write', () => {
  it.each([
    ['router', routerPrompt],
    ['planner', plannerPrompt],
  ])('%s: column values and recent messages are cut, schema and previous data turns stay', (phase, make) => {
    const out = expectClean(make(context(true)), phase, [STORED, EARLIER, SQL_LITERAL]);
    expect(out).toContain('SCHEMA_MARKER');
    expect(out).toContain('### Previous data turns');
  });

  it.each([
    ['router', routerPrompt],
    ['planner', plannerPrompt],
  ])('%s: a conversation without data turns is cut too', (phase, make) => {
    expectClean(make(context(false)), phase, [STORED, EARLIER]);
  });

  it('planner: the escalation section (dry-run text) is cut', () => {
    const escalation = buildPlannerEscalationSection({
      fastPath: true,
      escalated: true,
      violations: [`dry run failed: invalid value ${EXAMPLE}`],
    });
    // Data turns only, no "Recent messages" whose cut would take the section with it
    const turnsOnly = context(true).split('\n\n### Recent messages')[0];
    expectClean(plannerPrompt(turnsOnly) + escalation, 'planner', [STORED, EXAMPLE]);
  });

  it('sql builder: column values and the revision diagnosis are cut, the rules stay', () => {
    const out = expectClean(sqlPrompt(`Grain check failed (e.g. region=${EXAMPLE})`), 'sql_builder', [STORED, EXAMPLE]);
    expect(out).toContain('SCHEMA_MARKER');
    expect(out).toContain('## Rules');
  });

  const scopeInput = {
    summary: null,
    startingConcepts: [],
    conversation: context(false),
    preferences: [],
    maxConceptToolCalls: 5,
    maxSubQuestions: 3,
  } as any;

  it.each([
    ['research_scope', buildResearchScopePrompt, '## How to explore'],
    ['research_scope', buildResearchBriefPrompt, '## The brief'],
  ])('%s: the conversation is cut and what follows stays', (phase, make, next) => {
    const out = expectClean(make(scopeInput), phase, [EARLIER]);
    expect(out).toContain(next);
  });
});

describe('values of earlier steps (#558)', () => {
  const VALUE = 'FilledValueZapopan';
  const fill = (dialect: any, value: string) => {
    const out = fillStepRefs(
      'SELECT 1 FROM sales.orders WHERE region IN ({{step1.region}})',
      new Map([[1, { columns: ['region'], rows: [[value]], rowCount: 1, truncated: false }]]),
      dialect,
    );
    if (!out.ok) throw new Error(out.error);
    return out.sql;
  };

  it('the repair trace with earlier results keeps none of them in a shareable bundle', () => {
    const human = buildExecutorRepairPrompt(
      'Total',
      'SELECT 1 FROM sales.orders WHERE region = :region_1',
      placeholderError([':region_1']),
      'postgresql',
      undefined,
      undefined,
      `Step 1 (Regions):\nregion | total\n--- | ---\n${VALUE} | 10`,
    );
    expect(human).toContain(VALUE);
    const full = buildBundle(
      inputFor({}, {
        traces: [
          trace({
            phase: 'executor',
            purpose: 'sql_repair_step2',
            promptMessages: [
              { role: 'system', content: 'You are a SQL repair expert.' },
              { role: 'human', content: human },
            ],
            responseContent: fill('postgresql', VALUE),
          }, 1),
        ],
      }),
    );
    expect(JSON.stringify(redactBundle(full, { sensitiveValues: [] }))).not.toContain(VALUE);
  });

  it.each(['postgresql', 'duckdb', 'snowflake', 'mysql', 'databricks', 'sqlserver'])(
    '%s: the SQL with filled values redacts to no value',
    (dialect) => {
      // Quote, backslash and a non-ASCII letter: every literal form the fill can write
      const out = redactSqlLiterals(fill(dialect, `${VALUE} o'ñ \\' tail`), dialect);
      expect(out.ok).toBe(true);
      expect(JSON.stringify(out)).not.toContain(VALUE);
      expect(JSON.stringify(out)).not.toContain('tail');
    },
  );

  it('a placeholder error keeps no SQL or value in its error info', () => {
    const info = classifyError('postgresql', placeholderError([`'<CLASS_1_FROM_STEP_1 ${VALUE}>'`]));
    expect(info).toMatchObject({ category: 'syntax' });
    expect(JSON.stringify(info)).not.toContain(VALUE);
  });
});
