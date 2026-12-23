import { readFileSync } from 'fs';
import { join } from 'path';
import { buildVerifierPrompt } from '../agent/prompts/verifier.prompt';
import { buildReportPrompt } from '../agent/research/prompts/report.prompt';
import { ReflectOutputSchema } from '../agent/research/reflect.node';
import { buildBundle } from './build-bundle';
import { DiagnosticBundleSchema, type DiagnosticBundle, type DiagnosticLlmCall } from './bundle.types';
import { describeCall, REPLY_SCHEMAS } from './call-structure';
import { modelNamesOfDocument } from './error-info';
import { redactBundle } from './redact';
import { renderBundleMarkdown } from './render-markdown';
import { isDistinctive, NODE_MESSAGES, TEMPLATE_NAMES, templateLines, templateOf } from './template-lines';
import { ALL_FIXTURES, inputFor, standardInput, standardMetadata, trace } from './__fixtures__/bundle.fixtures';

const call = (over: Partial<DiagnosticLlmCall>): DiagnosticLlmCall =>
  ({ phase: 'x', purpose: null, promptMessages: [], responseContent: '', toolCalls: [], ...over }) as DiagnosticLlmCall;

describe('template lines (DIAG2.2, #544)', () => {
  it.each(TEMPLATE_NAMES)('%s: renders, and no line holds an input or is short', (name) => {
    const lines = templateLines(name);
    expect(lines.instructions.size).toBeGreaterThan(0);
    for (const line of [...lines.instructions, ...lines.headings, ...lines.replyHeadings]) {
      expect(line).not.toMatch(/zqxsentinel|987123654|undefined|\[object/);
    }
    for (const line of lines.instructions) expect(isDistinctive(line)).toBe(true);
    expect(templateLines(name)).toBe(lines);
  });

  it('a short line, a number or a table row is never distinctive', () => {
    for (const line of ['Madrid', '4471882', '| Juan Perez | Madrid | 12 | Norte |', 'one two three four | five']) {
      expect(isDistinctive(line)).toBe(false);
    }
  });

  it('the texts the nodes write around the prompts stand in the node sources', () => {
    const source = ['nodes/executor.node.ts', 'nodes/verifier.node.ts', 'nodes/validate.node.ts', 'utils/empty-result-probe.ts', 'research/reflect.node.ts', 'research/report.node.ts', 'combine/locked-combine.ts']
      .map((f) => readFileSync(join(__dirname, '../agent', f), 'utf8'))
      .join('\n')
      .replace(/' \+\s*'/g, '')
      .replace(/\\`/g, '`')
      .replace(/\\n/g, '\n');
    for (const text of Object.values(NODE_MESSAGES)) expect({ text, found: source.includes(text) }).toEqual({ text, found: true });
  });

  it('an unknown phase or purpose has no template', () => {
    expect(templateOf('some_new_phase', 'x')).toBeNull();
    expect(templateOf('verifier', 'new_purpose')).toBeNull();
    expect(templateOf('executor', 'sql_repair_step_x')).toBeNull();
    expect(templateOf('executor', 'sql_repair_step_2')).toBe('sql_repair');
  });
});

describe('describeCall', () => {
  it('describes a verifier call: roles, lengths, fixed lines, requested checks and their outcomes', () => {
    const prompt = buildVerifierPrompt({ acceptanceChecks: ['secreto uno', 'secreto dos'] } as any, [], false);
    const s = describeCall(
      call({ phase: 'verifier', purpose: 'verification_code', promptMessages: [{ role: 'system', content: prompt }], responseContent: 'print("x")' }),
      [{ name: 'row_count (step 1)', outcome: 'ok' }, { name: 'llm_check', outcome: 'a secret' }],
    )!;
    expect(s).toMatchObject({ template: 'verifier', promptChars: prompt.length, replyChars: 10, reply: { format: 'text', headings: [], shape: null } });
    expect(s.messages[0].headings).toEqual(expect.arrayContaining(['## Acceptance Checks', '## Execution Results', '## Instructions']));
    expect(s.messages[0].instructions).toContain('Write Python code that:');
    expect(s.checks).toEqual({ requested: 2, results: [{ name: 'row_count (step 1)', outcome: 'ok' }, { name: 'llm_check', outcome: null }] });
    expect(JSON.stringify(s)).not.toContain('secreto');
  });

  it('keeps only the report headings the template asks for', () => {
    const prompt = buildReportPrompt({ question: 'q', brief: { interpretation: 'q', population: null, timeScope: null }, findings: [], unanswered: [], assumptions: [], caveats: [], definitions: [], stoppedLine: null } as any);
    const s = describeCall(
      call({
        phase: 'research_report',
        purpose: 'research_report',
        promptMessages: [{ role: 'human', content: prompt }],
        responseContent: 'Juan leads.\n\n## What we found\n\nx\n\n## Juan Perez\n\n## Assumptions\n',
      }),
    )!;
    expect(s.reply.headings).toEqual(['## What we found', '## Assumptions']);
    expect(s.messages[0].instructions.length).toBeGreaterThan(5);
  });

  it('describes a reflection by schema key, enum code and list length, from the reply or its tool call', () => {
    const reply = { decision: 'add', reason: 'Juan', add: [{ text: 'Juan', purpose: 'Juan', dependsOn: ['Juan'], concepts: [], Juan: 1 }], drop: [], Juan: true };
    const shape = {
      decision: 'add',
      reason: 'text',
      add: { count: 1, items: [{ text: 'text', purpose: 'text', dependsOn: { count: 1, items: [] }, concepts: { count: 0, items: [] } }] },
      drop: { count: 0, items: [] },
    };
    const base = { phase: 'research_reflect', purpose: 'research_reflect' };
    expect(describeCall(call({ ...base, responseContent: JSON.stringify(reply) }))!.reply).toEqual({ format: 'json', headings: [], shape });
    expect(describeCall(call({ ...base, toolCalls: [{ name: 't', args: JSON.stringify(reply) }] }))!.reply.shape).toEqual(shape);
    expect(describeCall(call({ ...base, responseContent: '{"decision":"Juan"}' }))!.reply.shape).toEqual({});
    expect(describeCall(call({ ...base, responseContent: '["Juan"]' }))!.reply.shape).toBeNull();
  });

  it('the reflection shape follows the schema of the node', () => {
    const { shape } = ReflectOutputSchema;
    const known = (REPLY_SCHEMAS.research_reflect as any).object;
    expect(Object.keys(known).sort()).toEqual(Object.keys(shape).sort());
    expect(known.decision.enum).toEqual(shape.decision.options);
    expect(Object.keys(known.add.list.object).sort()).toEqual(Object.keys(shape.add.element.shape).sort());
  });

  it('never throws, and an unknown call has lengths and roles only', () => {
    const s = describeCall(call({ phase: 'new', promptMessages: [{ role: 'Juan', content: '## Plan\nYou are a data storyteller.' }], responseContent: '{"Juan":1}' }))!;
    expect(s).toEqual({
      template: null,
      promptChars: 35,
      replyChars: 10,
      messages: [{ role: 'unknown', chars: 35, headings: [], instructions: [] }],
      reply: { format: 'json', headings: [], shape: null },
      checks: null,
    });
    expect(describeCall({ phase: 'verifier', purpose: 'verification_code', promptMessages: null } as any)).toBeNull();
  });
});

// ─── Bundles ───

const MODEL = { semantic_model: [{ datasets: [{ name: 'orders', source: 'sales.orders', fields: [{ name: 'Amount' }, { name: 'region' }] }] }] };
const recorded = (over: Record<string, unknown> = {}) => ({
  kind: 'answer', stepId: 1, subQuestionId: null, queryId: 'q1', attempt: 'first', stage: 'validate', engine: 'postgresql',
  category: 'unknown_column', engineCode: '42703', identifiers: ['Amount'], ...over,
});
const llm = (b: DiagnosticBundle) => b.llmCalls as DiagnosticLlmCall[];
const both = (input: ReturnType<typeof inputFor>) => {
  const full = buildBundle({ ...input, modelNames: modelNamesOfDocument(MODEL) });
  return { full, shareable: redactBundle(full, { sensitiveValues: [] }) };
};

describe('error info in bundles', () => {
  it('is at both levels next to each error, with the driver code the run recorded, and in the Markdown', () => {
    const meta = {
      failedPhase: 'executor',
      error: 'canceling statement due to statement timeout',
      routing: { tier: 'analytical', violations: ['The warehouse dry run failed: column "amount" does not exist', 'Fan-out (x)'], escalationReason: 'the query failed its checks twice: The warehouse dry run failed: syntax error at end of input' },
      stepResults: [
        { stepId: 1, strategy: 'sql', repaired: true, queryId: 'q1', failedStage: 'execute', error: 'SQL Error: relation "sales.orders" does not exist', reconcile: { columns: [], row: null, error: 'permission denied for table orders' } },
      ],
      executedQueries: [{ id: 'q1', stepId: 1, kind: 'answer', engine: 'warehouse', dialect: 'postgresql', sql: 'SELECT 1', error: 'relation "sales.orders" does not exist' }],
      diagnostics: {
        context: { schemaVersion: 1 },
        signals: [],
        sqlErrors: [recorded(), recorded({ attempt: 'final', stage: 'execute', category: 'unknown_table', engineCode: '42P01', identifiers: ['orders'] })],
      },
    };
    const { full, shareable } = both(inputFor(meta, { status: 'failed', traces: [trace({ phase: 'router', error: '429 quota of Juan' }, 1)] }));
    const table = { category: 'unknown_table', engineCode: '42P01', identifiers: ['sales.orders'] };
    for (const b of [full, shareable]) {
      expect(() => DiagnosticBundleSchema.parse(b)).not.toThrow();
      expect(b.outcome.errorInfo).toEqual({ category: 'timeout', engineCode: null, identifiers: [] });
      expect(b.outcome.escalationErrorInfo).toMatchObject({ category: 'syntax' });
      expect(b.outcome.routingViolationsErrorInfo).toEqual([{ category: 'unknown_column', engineCode: null, identifiers: ['Amount'] }, null]);
      expect(b.steps[0].errorInfo).toEqual(table);
      expect(b.steps[0].firstErrorInfo).toEqual({ category: 'unknown_column', engineCode: '42703', identifiers: ['Amount'] });
      expect(b.steps[0].reconcile!.errorInfo).toEqual({ category: 'permission', engineCode: null, identifiers: ['orders'] });
      expect(b.queries[0].errorInfo).toEqual(table);
      expect(llm(b)[0].errorInfo).toEqual({ category: 'resource_limit', engineCode: null, identifiers: [] });
      expect(b.sqlErrors).toHaveLength(2);
      const md = renderBundleMarkdown(b);
      expect(md).toContain('**Error of the first attempt:** unknown_column, code 42703, names Amount');
      expect(md).toContain('(unknown_table, code 42P01, names sales.orders)');
      expect(md).toContain('## SQL errors recorded during the run');
    }
    expect(shareable.steps[0].error).toEqual({ redacted: true, reason: 'error_text' });
    expect(shareable.queries[0].error).toEqual({ redacted: true, reason: 'error_text' });
  });

  it('does not take the first error of an earlier run of the step', () => {
    const meta = (step: Record<string, unknown>, sqlErrors: unknown[]) =>
      inputFor({ stepResults: [{ stepId: 1, ...step }], diagnostics: { context: {}, signals: [], sqlErrors } });
    expect(both(meta({ queryId: 'q2' }, [recorded()])).full.steps[0].firstErrorInfo).toBeNull();
    expect(both(meta({ repaired: true, queryId: 'q1' }, [recorded()])).full.steps[0].firstErrorInfo).not.toBeNull();
    // The dry run failed again after the repair: no query ran
    const failed = [recorded({ queryId: null }), recorded({ queryId: null, attempt: 'final', category: 'syntax' })];
    expect(both(meta({ error: 'SQL Error: x' }, failed)).full.steps[0].firstErrorInfo).toMatchObject({ category: 'unknown_column' });
    // A sub-question's step 1 is another step
    expect(both(meta({ repaired: true }, [recorded({ subQuestionId: 'sq1' })])).full.steps[0].firstErrorInfo).toBeNull();
  });

  it('messages stored before this have a category from their stored text, no first error and an empty list', () => {
    const { shareable } = both(inputFor({ stepResults: [{ stepId: 1, repaired: true }, { stepId: 2, error: 'SQL Error: column "amount" does not exist' }] }));
    expect(shareable.sqlErrors).toEqual([]);
    expect(shareable.steps.map((s) => [s.errorInfo?.category ?? null, s.firstErrorInfo])).toEqual([[null, null], ['unknown_column', null]]);
    for (const [, make] of ALL_FIXTURES) expect(both(make()).full.header.schemaVersion).toBe(1);
  });
});

describe('structure in bundles', () => {
  it('is only on calls whose texts are removed, at level shareable only', () => {
    const { full, shareable } = both(standardInput());
    expect(llm(full).every((c) => c.structure === null)).toBe(true);
    const has = Object.fromEntries(llm(shareable).map((c) => [`${c.phase}/${c.purpose}`, c.structure !== null]));
    expect(has).toMatchObject({ 'router/route': false, 'planner/plan_generation': false, 'executor/sql_repair_step_1': true, 'verifier/verification': true, 'some_new_phase/whatever': true });
    expect(renderBundleMarkdown(shareable)).toContain('Structure: template sql_repair;');
  });

  it('gives check results to the last verifier call only', () => {
    const v = (i: number) => trace({ phase: 'verifier', purpose: 'verification_code' }, i);
    const { shareable } = both(inputFor(standardMetadata(), { traces: [v(1), v(2)] }));
    expect(llm(shareable).map((c) => c.structure!.checks!.results)).toEqual([[], [{ name: 'row_count', outcome: 'ok' }]]);
  });

  it('is absent when the sensitive values are not available', () => {
    const b = redactBundle(buildBundle(standardInput()), { sensitiveValues: null });
    expect(llm(b).every((c) => c.structure === null)).toBe(true);
  });
});

describe('leaks', () => {
  /** Distinctive values in every place a value can stand; `Amount` equals a field of the model on purpose. */
  const S = (where: string) => `Xolotl${where}`;
  const nasty = (w: string) =>
    [
      `## ${S(`${w}Heading`)}`, '# Top customers of ' + S(`${w}Heading2`), `| ${S(`${w}Cell`)} | 7734519 |`, `- ${S(`${w}Bullet`)} is the best customer of the whole region`,
      `1. ${S(`${w}Check`)} must be over 7734519`, S(`${w}Word`), JSON.stringify({ [S(`${w}Key`)]: S(`${w}JsonValue`), decision: S(`${w}Enum`) }),
      `You are a data storyteller. ${S(`${w}Suffix`)}`, `## Plan ${S(`${w}HeadingSuffix`)}`,
    ].join('\n');
  const PURPOSES: Array<[string, string]> = [
    ['verifier', 'verification_code'], ['executor', 'sql_repair_step_1'], ['executor', 'python_gen_step_1'], ['executor', 'empty_result_repair'],
    ['validate', 'simple_query_repair'], ['explainer', 'narrative'], ['explainer', 'narrative_rewrite'], ['explainer', 'conversational_narrative'],
    ['explainer', 'information_narrative'], ['research_reflect', 'research_reflect'], ['research_report', 'research_report'],
    ['research_outside_context', 'research_outside_context'], ['research_combine', 'research_combine'], ['control_sql', 'control_sql'], ['new_phase', 'new'],
  ];
  const ERRORS = [
    `invalid input syntax for type integer: "${S('Err1')}"`, `column "${S('Err2')}" does not exist`, `relation "${S('Err3')}" does not exist`,
    `Conversion Error: Could not convert string '${S('Err4')}' to INT32`, `[${S('ERR5').toUpperCase()}] x`, `ER_${S('ERR6').toUpperCase()}: x`,
    `Unknown column '${S('Err7')}' in 'field list'`, `${S('Err8')}`, `Columns "${S('Err9')}" are not in the schemas of the datasets used (x)`,
  ];

  const isRepair = (purpose: string) => /^s\w+_repair/.test(purpose);

  it.each(ERRORS)('nothing planted in errors, prompts and replies survives: %s', (error) => {
    const meta = standardMetadata() as any;
    meta.error = error;
    meta.routing = { ...meta.routing, violations: [`The warehouse dry run failed: ${error}`], escalationReason: `the query failed its checks twice: The warehouse dry run failed: ${error}` };
    meta.cannotAnswer = { reason: 'join_check_failed', detail: error, missingDatasets: [], missingJoins: [], missingConcepts: [], concepts: [] };
    meta.stepResults[0].error = `SQL Error: ${error}`;
    meta.stepResults[0].reconcile.error = error;
    meta.executedQueries[0].error = error;
    meta.verificationReport.checks.push({ name: S('CheckName'), passed: false, message: S('CheckMessage') });
    meta.diagnostics.sqlErrors = [recorded({ engineCode: S('Code'), category: S('Category') }), recorded({ queryId: `${S('Q')} x`, engineCode: S('Code'), extra: S('Extra') })];
    const traces = PURPOSES.map(([phase, purpose], i) =>
      trace(
        {
          phase,
          purpose,
          // The two SQL repairs keep their system message (fixed, or the router's schema prompt) and the replayed query;
          // the message with the error text is the hidden one
          promptMessages: isRepair(purpose)
            ? [{ role: 'system', content: NODE_MESSAGES.sqlRepair }, { role: 'ai', content: '{"sql":"SELECT 1"}' }, { role: 'human', content: nasty('Human') }]
            : [{ role: 'system', content: nasty('Sys') }, { role: 'human', content: `## Acceptance Checks\n${nasty('Human')}` }],
          responseContent: isRepair(purpose) ? `{"sql":"SELECT '${S('ReplySql')}'"}` : i % 2 ? nasty('Reply') : JSON.stringify({ [S('ReplyKey')]: 1, decision: S('ReplyEnum'), reason: S('ReplyText'), add: [{ text: S('ReplyItem'), [S('ReplyItemKey')]: true }], drop: [S('ReplyDrop')] }),
          toolCalls: [{ name: 'reflect', args: { [S('ArgKey')]: S('ArgValue') } }],
          error,
        },
        i + 1,
      ),
    );
    const { shareable } = both(inputFor(meta, { status: 'failed', traces }));
    expect(() => DiagnosticBundleSchema.parse(shareable)).not.toThrow();
    for (const text of [JSON.stringify(shareable), renderBundleMarkdown(shareable)]) {
      expect(text.match(/xolotl\w*/gi) ?? []).toEqual([]);
      expect(text).not.toContain('7734519');
    }
    expect(llm(shareable).every((c) => c.structure !== null && c.errorInfo !== null)).toBe(true);
  });
});
