import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { isRedacted, type DiagnosticBundle } from './bundle.types';
import { buildBundle } from './build-bundle';
import { CONCEPT_TOOL_NUMBER_KEYS, KNOWN_CODES, STRUCTURAL_NUMBER_KEYS, redactBundle } from './redact';
import { renderBundleMarkdown } from './render-markdown';
import { inputFor, standardMetadata, trace } from './__fixtures__/bundle.fixtures';

const share = (meta: unknown, overrides: Parameters<typeof inputFor>[1] = {}) =>
  redactBundle(buildBundle(inputFor(meta, { traces: [], feedback: [], ...overrides })), { sensitiveValues: [] });

const calls = (b: DiagnosticBundle) => b.llmCalls as Exclude<DiagnosticBundle['llmCalls'], { purged: true }>;

describe('numbers in structured replies and tool arguments', () => {
  const FILTER = 731946;

  it('masks every number of a planner reply except the plan step numbers', () => {
    const reply = { threshold: FILTER, steps: [{ id: 2, stepId: 2, dependsOn: [1], minimum: FILTER, limit: FILTER, depth: FILTER, ok: true, none: null }] };
    const b = share({}, { traces: [trace({ phase: 'planner', responseContent: JSON.stringify(reply) }, 1)] });
    expect(JSON.parse(calls(b)[0].responseContent as string)).toEqual({
      threshold: 0,
      steps: [{ id: 2, stepId: 2, dependsOn: [1], minimum: 0, limit: 0, depth: 0, ok: true, none: null }],
    });
    expect(JSON.stringify(b)).not.toContain(String(FILTER));
    expect(b.redaction.counts.numbers).toBeGreaterThanOrEqual(4);
  });

  it('masks a numeric filter in query_database arguments, limit and depth included', () => {
    const args = { sql: `SELECT a FROM t WHERE b > ${FILTER}`, minimum: FILTER, limit: FILTER, depth: 2, stepId: 3 };
    const b = share({ toolCalls: [{ phase: 'executor', stepId: 3, name: 'query_database', args, result: '1 rows' }] });
    expect(JSON.parse(b.toolCalls[0].args as string)).toEqual({ sql: 'SELECT a FROM t WHERE b > 0', minimum: 0, limit: 0, depth: 0, stepId: 3 });
  });

  it.each(['search_concepts', 'get_concept', 'concept_neighbourhood', 'concept_hierarchy'])(
    'keeps limit and depth of %s, in tool calls and in a model call',
    (name) => {
      const args = { name: 'Order', limit: 7, depth: 2, minimum: FILTER };
      const b = share(
        { toolCalls: [{ phase: 'research_scope', name, args, result: '' }] },
        { traces: [trace({ phase: 'research_scope', toolCalls: [{ name, args }] }, 1)] },
      );
      for (const out of [b.toolCalls[0].args, calls(b)[0].toolCalls[0].args]) {
        expect(JSON.parse(out as string)).toEqual({ name: 'Order', limit: 7, depth: 2, minimum: 0 });
      }
    },
  );

  it('exports the key sets the rule uses', () => {
    expect([...STRUCTURAL_NUMBER_KEYS].sort()).toEqual(['dependsOn', 'id', 'stepId']);
    expect([...CONCEPT_TOOL_NUMBER_KEYS].sort()).toEqual(['dependsOn', 'depth', 'id', 'limit', 'stepId']);
  });
});

describe('one-token errors, reasons and caveats', () => {
  const WORD = 'Ocelotlan';
  const marker = { redacted: true, reason: 'error_text' };

  it('removes a one-word value that stands where an error or a reason stands', () => {
    const b = share(
      {
        error: WORD,
        routing: { escalationReason: WORD, violations: [WORD] },
        cannotAnswer: { reason: WORD, detail: WORD },
        stepResults: [{ stepId: 1, error: WORD }],
        executedQueries: [{ id: 'q1', sql: 'SELECT 1', error: WORD }],
        caveats: [WORD],
      },
      { status: 'failed', content: WORD },
    );
    for (const value of [
      b.outcome.error,
      b.outcome.escalationReason,
      b.outcome.routingViolations[0],
      b.outcome.cannotAnswer!.reason,
      b.outcome.cannotAnswer!.detail,
      b.steps[0].error,
      b.queries[0].error,
      b.checks.caveats[0],
    ]) {
      expect(value).toEqual(marker);
    }
    expect(JSON.stringify(b)).not.toContain(WORD);
    expect(renderBundleMarkdown(b)).not.toContain(WORD);
  });

  it('keeps a code the agent defines', () => {
    const b = share({ error: 'planning_failed', cannotAnswer: { reason: 'no_data_yet' }, caveats: ['business_terms_failed'] });
    expect(b.outcome.error).toBe('planning_failed');
    expect(b.outcome.cannotAnswer!.reason).toBe('no_data_yet');
    expect(b.checks.caveats).toEqual(['business_terms_failed']);
  });

  it('keeps the refusal code of messages stored before Deep research became always available (#540)', () => {
    const b = share({ error: 'RESEARCH_DISABLED', mode: 'deep_research' }, { status: 'failed', content: '' });
    expect(b.outcome.error).toBe('RESEARCH_DISABLED');
  });

  it('holds every literal run error, cannot-answer and research reason of the agent source', () => {
    const agent = join(__dirname, '..', 'agent');
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const path = join(dir, n);
        if (statSync(path).isDirectory()) return n === '__tests__' ? [] : files(path);
        return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
      });
    const source = files(agent)
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');

    const found = new Set<string>();
    const collect = (re: RegExp, within = source) => {
      for (const m of within.matchAll(re)) found.add(m[1]);
    };
    // Unions of reason types
    for (const name of ['NotAnswerableReason', 'ResearchStopReason']) {
      const union = new RegExp(`export type ${name} =([^;]+);`).exec(source);
      expect(union).not.toBeNull();
      collect(/'([A-Za-z_]+)'/g, union![1]);
    }
    // Literals assigned as a run error, a code or a reason
    collect(/\b(?:error|code): '([a-z_]+)'/g);
    collect(/\b(?:raw\.)?reason(?::| =)\s*(?:[^;,\n]*(?:\?\?|\?|:) )?'([a-z_]+)'/g);
    collect(/\bconst (?:SQL_GENERATION_FAILED|NO_MATCHING_DATA|NO_DATA_YET)\b[^=]*= '([a-z_]+)'/g);

    // Guard against a pattern that silently stops matching
    expect([...found]).toEqual(
      expect.arrayContaining(['no_datasets', 'research_failed', 'no_join_path', 'cannot_combine', 'sql_generation_failed', 'maxQueries']),
    );
    // Reasons of a retried model call (`llm_retry` activity) and of the answer numbers check: enums of fields that are not redacted by code
    const notReasonFields = new Set(['invalid_output', 'output_limit', 'timeout', 'error', 'no_data_steps', 'no_numeric_rows', 'truncated', 'oversized']);
    expect([...found].filter((code) => !notReasonFields.has(code) && !KNOWN_CODES.has(code))).toEqual([]);
  });
});

describe('result column names', () => {
  const step = (sql: string, columns: string[], extra: Record<string, unknown> = {}, dialect = 'postgresql') =>
    share({
      stepResults: [{ stepId: 1, sqlResult: { columns, rowCount: 1 }, ...extra }],
      executedQueries: [{ id: 'q1', stepId: 1, kind: 'answer', engine: 'warehouse', dialect, sql }],
    });
  const names = (b: DiagnosticBundle) => b.steps[0].columns.map((c) => c.name);

  it('replaces data-derived PIVOT columns and keeps the grouped one', () => {
    const sql = "SELECT * FROM (SELECT region, customer, amount FROM sales) PIVOT (SUM(amount) FOR customer IN ('Ximena', 'Yolanda'))";
    const b = step(sql, ['region', 'Ximena', 'Yolanda']);
    expect(names(b)).toEqual(['region', '[column]', '[column]']);
    expect(b.steps[0].columns[1].label).toBeNull();
    expect(b.redaction.counts.columns).toBe(2);
    expect(renderBundleMarkdown(b)).not.toContain('Ximena');
  });

  it('replaces every column of SELECT *', () => {
    expect(names(step('SELECT * FROM sales', ['region', 'total']))).toEqual(['[column]', '[column]']);
  });

  it('replaces a name present only inside a literal or a comment', () => {
    const b = step("SELECT CASE WHEN a = 1 THEN 'Durango' END FROM t -- Colima", ['Durango', 'Colima']);
    expect(names(b)).toEqual(['[column]', '[column]']);
  });

  it.each([
    ['postgresql', 'SELECT SUM(a) AS "Order Total" FROM t', 'Order Total'],
    ['mysql', 'SELECT SUM(a) AS `Order Total` FROM t', 'Order Total'],
    ['sqlserver', 'SELECT SUM(a) AS [Order Total] FROM t', 'Order Total'],
    ['snowflake', 'SELECT SUM(a) AS total FROM t', 'TOTAL'],
  ])('keeps a quoted or differently cased identifier (%s)', (dialect, sql, column) => {
    expect(names(step(sql, [column], {}, dialect))).toEqual([column]);
  });

  it('checks the reconcile columns against the reconcile statement only', () => {
    const b = step('SELECT region, amount FROM t', ['region'], {
      reconcile: { sql: 'SELECT SUM(amount) AS total FROM t', columns: ['total', 'region'], row: [1] },
    });
    expect(b.steps[0].reconcile!.columns).toEqual(['total', '[column]']);
  });

  it('checks finding columns against the queries of that finding', () => {
    const b = share({
      mode: 'deep_research',
      research: {
        brief: { subQuestions: [{ id: 'sq1', text: 'Totals', purpose: 'base', dependsOn: [], concepts: [] }] },
        report: { findings: [{ id: 'f1', subQuestionId: 'sq1', status: 'confirmed', columns: ['region', 'Ximena'] }] },
      },
      executedQueries: [
        { id: 'q1', findingId: 'f1', subQuestionId: 'sq1', engine: 'warehouse', dialect: 'postgresql', sql: 'SELECT region FROM t' },
        { id: 'q2', findingId: 'f2', subQuestionId: 'sq2', engine: 'warehouse', dialect: 'postgresql', sql: 'SELECT "Ximena" FROM u' },
      ],
    });
    expect(b.research!.subQuestions[0].finding!.columns).toEqual(['region', '[column]']);
  });

  it('removes the result columns a grain check message lists', () => {
    const message = 'Step 1: Declared group-by column(s) city are not in the result (columns: region, Ximena (VIP)); grain not checked.';
    const meta = standardMetadata();
    meta.verificationReport.checks = [{ name: 'grain', passed: true, outcome: 'finding', source: 'code', message }];
    meta.evidence.checks = [{ name: 'grain (step 1)', outcome: 'ok', detail: message }];
    meta.caveats = [message];
    const b = share(meta);
    expect(JSON.stringify(b)).not.toContain('Ximena (VIP)');
    expect(b.checks.verification!.checks[0].message).toContain('grain not checked');
    expect(b.checks.caveats.every((c) => !isRedacted(c))).toBe(true);
  });
});
