import { DiagnosticBundleSchema, isRedacted, type DiagnosticBundle } from './bundle.types';
import { buildBundle } from './build-bundle';
import { redactBundle, redactSqlLiterals, SensitiveValueMatcher } from './redact';
import { renderBundleMarkdown } from './render-markdown';
import {
  ALL_FIXTURES,
  PLANTED,
  REVIEW,
  SCHEMA_TEXT,
  SENSITIVE,
  clarificationInput,
  failedInput,
  inputFor,
  researchInput,
  standardInput,
  standardMetadata,
  trace,
} from './__fixtures__/bundle.fixtures';

const share = (input = standardInput(), sensitiveValues: string[] | null = SENSITIVE) =>
  redactBundle(buildBundle(input), { sensitiveValues });

const assertNoneOf = (bundle: DiagnosticBundle, needles: string[]) => {
  const json = JSON.stringify(bundle).toLowerCase();
  const markdown = renderBundleMarkdown(bundle).toLowerCase();
  for (const needle of needles) {
    expect({ needle, inJson: json.includes(needle.toLowerCase()) }).toEqual({ needle, inJson: false });
    expect({ needle, inMarkdown: markdown.includes(needle.toLowerCase()) }).toEqual({ needle, inMarkdown: false });
  }
};

const calls = (b: DiagnosticBundle) => {
  if (!Array.isArray(b.llmCalls)) throw new Error('purged');
  return b.llmCalls;
};

describe('redactSqlLiterals', () => {
  const ok = (sql: string, dialect?: string | null) => {
    const r = redactSqlLiterals(sql, dialect);
    if (!r.ok) throw new Error(`unparseable: ${sql}`);
    return r;
  };

  it.each([
    ["SELECT * FROM t WHERE a = 'O''Brien secret'", "SELECT * FROM t WHERE a = '?'"],
    ["SELECT E'it\\'s secret', 1", "SELECT E'?', 0"],
    ['SELECT $$secret$$, $tag$ se$$cret $tag$', "SELECT '?', '?'"],
    ['SELECT 3.14, .5, 1e-9, 0x1F, 10L LIMIT 25 OFFSET 5', 'SELECT 0, 0, 0, 0, 0 LIMIT 0 OFFSET 0'],
    ['SELECT col1, t2.x, finding_sq1, $1 FROM t2', 'SELECT col1, t2.x, finding_sq1, $1 FROM t2'],
  ])('%s', (sql, expected) => {
    expect(ok(sql, 'postgresql').sql).toBe(expected);
  });

  it('removes line comments and nested block comments', () => {
    const r = ok('SELECT a -- secret one\nFROM t /* outer /* secret two */ still secret */ WHERE b = 1', 'postgresql');
    expect(r.sql).not.toMatch(/secret/);
    expect(r.sql).toContain('WHERE b = 0');
    expect(r.comments).toBe(2);
    expect(r.literals).toBe(1);
  });

  it('removes a comment that is not closed with everything after it', () => {
    expect(ok('SELECT a /* secret', 'postgresql').sql).toBe('SELECT a');
  });

  it.each(['postgresql', 'snowflake', 'duckdb', 'sqlserver'])('keeps double-quoted identifiers for %s', (d) => {
    expect(ok('SELECT "Order Total" FROM "s"."t"', d).sql).toBe('SELECT "Order Total" FROM "s"."t"');
  });

  it.each(['mysql', 'databricks', null, undefined, 'unknown'])('masks double-quoted tokens for %s', (d) => {
    expect(ok('SELECT * FROM t WHERE a = "secret"', d).sql).toBe('SELECT * FROM t WHERE a = "?"');
  });

  it('keeps backtick and SQL Server bracket identifiers', () => {
    expect(ok('SELECT `a b` FROM `t`', 'mysql').sql).toBe('SELECT `a b` FROM `t`');
    expect(ok('SELECT [Order Total] FROM [dbo].[t]', 'sqlserver').sql).toBe('SELECT [Order Total] FROM [dbo].[t]');
  });

  it('removes MySQL # comments and Snowflake // comments', () => {
    for (const d of ['mysql', null]) expect(ok('SELECT a # secret\nFROM t', d).sql).not.toContain('secret');
    expect(ok('SELECT a // secret\nFROM t', 'snowflake').sql).not.toContain('secret');
    // PostgreSQL JSON operators are not comments, also when the dialect is not known
    expect(ok("SELECT a #>> '{x}', b FROM t", 'postgresql').sql).toContain(', b FROM t');
    expect(ok("SELECT a #>> '{x}', b FROM t", null).sql).toContain(', b FROM t');
  });

  it.each([
    "SELECT 'secret",
    'SELECT $$secret',
    'SELECT $t$secret $x$',
    'SELECT "secret',
    'SELECT `secret',
    "SELECT 'a\\'secret' FROM t",
  ])('is unparseable: %s', (sql) => {
    expect(redactSqlLiterals(sql, null)).toEqual({ ok: false, reason: 'unparseable' });
  });
});

describe('SensitiveValueMatcher', () => {
  const m = new SensitiveValueMatcher(['Tijuana Norte', 'Quetzalcoatl', 'QZ', 'active', '***']);

  it('matches case-insensitively across whitespace, on word boundaries', () => {
    expect(m.replace('TIJUANA\n  norte and quetzalcoatl').text).toBe('[value] and [value]');
    expect(m.replace('is_active stays, active goes').text).toBe('is_active stays, [value] goes');
  });

  it('replaces a value of two characters only between quotes', () => {
    expect(m.replace('state "QZ" and \'qz\' but QZ alone').text).toBe('state "[value]" and \'[value]\' but QZ alone');
  });

  it('counts values it cannot match', () => {
    expect(m.unmatchable).toBe(1);
    expect(m.size).toBe(4);
  });
});

describe('redactBundle (#516)', () => {
  const NEVER = Object.values(PLANTED);

  it.each(ALL_FIXTURES)('%s: no planted string survives in JSON or Markdown', (_name, make) => {
    const input = make();
    const full = buildBundle(input);
    const before = structuredClone(full);
    const b = redactBundle(full, { sensitiveValues: SENSITIVE });
    expect(full).toEqual(before);
    expect(b.header.level).toBe('shareable');
    expect(() => DiagnosticBundleSchema.parse(b)).not.toThrow();
    assertNoneOf(b, NEVER);
    expect(b.redaction.level).toBe('shareable');
    expect(b.redaction.notes.length).toBeGreaterThan(0);
    expect(Object.values(b.redaction.counts).some((n) => n > 0)).toBe(true);
  });

  it('keeps the question (minus values), planning prompts with schema text, and masked SQL', () => {
    const b = share();
    expect(b.question.text).toBe('Total revenue per region for [value] and [value]');
    for (const phase of ['router', 'planner', 'sql_builder', 'research_scope']) {
      const call = calls(b).find((c) => c.phase === phase)!;
      expect({ phase, content: call.promptMessages[0].content }).toEqual({ phase, content: expect.stringContaining(SCHEMA_TEXT) });
    }
    expect(b.steps[0].sql.executed).toContain('SELECT "region", SUM(amount) AS total FROM sales.orders');
    expect(b.queries[0].sql).toContain("note = '?'");
  });

  it('replaces row-reading calls by markers with their reasons', () => {
    const b = share();
    const reasons = (m: DiagnosticBundle extends never ? never : any) => (isRedacted(m) ? m.reason : m);
    for (const phase of ['verifier', 'explainer', 'research_reflect', 'research_report', 'some_new_phase']) {
      const call = calls(b).find((c) => c.phase === phase)!;
      expect(reasons(call.responseContent)).toBe('contains_result_values');
      expect(call.promptMessages.map((m) => reasons(m.content))).toEqual(['contains_result_values']);
    }
    const python = calls(b).find((c) => c.purpose === 'python_gen_step_1')!;
    expect(reasons(python.responseContent)).toBe('contains_result_values');
    const repair = calls(b).find((c) => c.purpose === 'sql_repair_step_1')!;
    expect(reasons(repair.promptMessages[1].content)).toBe('error_text');
    expect(reasons(repair.responseContent)).toBe('see_steps_sql');
    expect(reasons(repair.error)).toBe('error_text');
    const validate = calls(b).find((c) => c.purpose === 'simple_query_repair')!;
    expect(validate.promptMessages[1].content).toContain('[value]');
    expect(validate.promptMessages[2].content).toContain("route: simple\nquery: {");
    expect(reasons(validate.promptMessages[3].content)).toBe('error_text');
    expect(reasons(b.answer.text)).toBe('contains_result_values');
    expect(reasons(b.toolCalls.find((t) => t.name === 'run_python')!.args)).toBe('model_written_code');
    expect(reasons(b.toolCalls.find((t) => t.name === 'mystery_tool')!.args)).toBe('unknown_tool_arguments');
    expect(reasons(b.feedback[0].comment)).toBe('omitted');
    expect(reasons(calls(b)[0].reasoningSummary)).toBe('omitted');
    expect(reasons(b.checks.evidence!.filters[0].value)).toBe('omitted');
    expect(b.timeline.events.find((e) => e.kind === 'llm_thinking')!.detail).toEqual({ callIndex: 1 });
  });

  describe('review (#545)', () => {
    const { reviewNote, reviewLiteral, sqlNumber, comment } = PLANTED;

    it('full copies the review without a person', () => {
      expect(buildBundle(standardInput()).review).toEqual({
        rootCause: 'wrong_filter_or_date',
        expectedOutcome: 'answer',
        expectedDatasets: ['orders', 'customers'],
        expectedConcepts: ['Customer'],
        correctedSql: REVIEW.correctedSql,
        note: reviewNote,
        tracesKept: true,
        reviewedAt: '2026-12-20T11:00:06.000Z',
      });
      const people = { id: 'r1', createdById: 'user-x', updatedById: 'user-y', keepTracesSetById: 'user-z' };
      const json = JSON.stringify(buildBundle(inputFor(standardMetadata(), { review: { ...REVIEW, ...people } as any })));
      for (const id of ['user-x', 'user-y', 'user-z']) expect(json).not.toContain(id);
    });

    it.each([[SENSITIVE], [null]])('shareable keeps the cause, the names and the masked SQL, and omits the note', (values) => {
      const b = share(standardInput(), values);
      expect(b.review).toEqual({
        rootCause: 'wrong_filter_or_date',
        expectedOutcome: 'answer',
        expectedDatasets: ['orders', 'customers'],
        expectedConcepts: ['Customer'],
        correctedSql: `SELECT "region", SUM(amount) FROM sales.orders\nWHERE state = '?' AND amount > 0`,
        note: { redacted: true, reason: 'omitted' },
        tracesKept: true,
        reviewedAt: '2026-12-20T11:00:06.000Z',
      });
      assertNoneOf(b, [reviewNote, reviewLiteral, sqlNumber, comment]);
    });

    it('reads the SQL in the dialect of the connection when the answer ran no query', () => {
      const review = { ...REVIEW, correctedSql: `SELECT "region" FROM t // ${comment}` };
      const full = buildBundle(inputFor({}, { traces: [], review }));
      const b = redactBundle(full, { sensitiveValues: [], connectionDialect: 'snowflake' });
      expect(b.review!.correctedSql).toBe('SELECT "region" FROM t');
    });

    it('removes corrected SQL whose literals cannot be delimited', () => {
      const b = share(inputFor(standardMetadata(), { review: { ...REVIEW, correctedSql: `SELECT '${reviewLiteral}` } }));
      expect(b.review!.correctedSql).toEqual({ redacted: true, reason: 'unparseable' });
    });

    it('is null when nobody reviewed the answer', () => {
      const input = inputFor(standardMetadata(), { review: undefined });
      expect(buildBundle(input).review).toBeNull();
      expect(share(input).review).toBeNull();
      expect(buildBundle(input).header.schemaVersion).toBe(1);
    });
  });

  it('keeps the answer text of a clarification, cleaned', () => {
    expect(share(clarificationInput()).answer.text).toBe('Which revenue do you mean for [value]?');
  });

  it('drops the answer of a failed run as an error text', () => {
    expect(share(failedInput()).answer.text).toEqual({ redacted: true, reason: 'error_text' });
  });

  it('without sensitive values removes every free text but keeps masked SQL', () => {
    for (const make of [standardInput, researchInput, clarificationInput]) {
      const b = share(make(), null);
      expect(() => DiagnosticBundleSchema.parse(b)).not.toThrow();
      assertNoneOf(b, Object.values(PLANTED));
      expect(b.question.text).toEqual({ redacted: true, reason: 'sensitive_values_unavailable' });
      for (const call of calls(b)) {
        for (const m of call.promptMessages) expect(isRedacted(m.content)).toBe(true);
        expect(isRedacted(call.responseContent)).toBe(true);
      }
      expect(b.redaction.notes.join(' ')).toContain('sensitive_values_unavailable');
    }
    const b = share(standardInput(), null);
    expect(b.steps[0].sql.executed).toContain('SELECT "region"');
    expect(b.queries[0].sql).toContain("note = '?'");
  });

  it('counts what was done', () => {
    const { counts } = share().redaction;
    for (const key of ['sqlStatements', 'sqlLiterals', 'sqlComments', 'values', 'redactedTexts', 'omitted', 'texts'] as const) {
      expect({ key, positive: counts[key] > 0 }).toEqual({ key, positive: true });
    }
  });

  it('marks SQL that cannot be delimited', () => {
    const meta = standardMetadata();
    meta.executedQueries[0].sql = `SELECT '${PLANTED.sqlLiteral}`;
    const b = share(inputFor(meta));
    expect(b.queries[0].sql).toEqual({ redacted: true, reason: 'unparseable' });
    assertNoneOf(b, [PLANTED.sqlLiteral]);
  });

  it('keeps purged traces purged', () => {
    expect(share(inputFor(standardMetadata(), { traces: [] })).llmCalls).toEqual({ purged: true });
  });

  it('removes result values that check messages written from rows carry', () => {
    const meta = standardMetadata();
    const llm = `${PLANTED.resultName} has an unexpected total`;
    const grain =
      `Grain check failed: 1 combination(s) of the group-by columns (customer) appear more than once (e.g. customer=${PLANTED.resultName} (VIP)). ` +
      'Each group must be one row.';
    meta.verificationReport = {
      status: 'failed',
      passed: false,
      checks: [
        { name: 'grain', passed: false, outcome: 'failed', source: 'code', stepId: 1, message: `Step 1: ${grain}` },
        { name: `${PLANTED.resultName} total`, passed: false, source: 'llm', message: llm },
      ],
    };
    meta.evidence.checks = [
      { name: 'grain (step 1)', outcome: 'failed', detail: `Step 1: ${grain}` },
      { name: `${PLANTED.resultName} total`, outcome: 'failed', detail: llm },
      // A model may give its check the name of a code check
      { name: 'row_count (step 1)', outcome: 'failed', detail: llm },
    ];
    meta.evidence.caveats = [`Verification found issues: ${llm}`];
    meta.caveats = [
      `Verification found issues: ${llm}`,
      `The results were not verified: verification could not be completed (${llm}).`,
      `Some checks could not be made from the results, so they do not confirm the answer: ${llm}.`,
    ];
    meta.research = {
      report: {
        findings: [
          {
            subQuestionId: 'sq1',
            id: 'f1',
            status: 'inconclusive',
            reason: `${PLANTED.resultName} total: ${llm}`,
            evidence: { checks: [{ name: `${PLANTED.resultName} total`, outcome: 'failed', detail: llm }, { name: 'grain (step 1)', outcome: 'failed', detail: grain }] },
          },
          { subQuestionId: 'sq2', id: 'f2', status: 'inconclusive', reason: `grain (step 1): ${grain}` },
        ],
      },
    };
    const b = share(inputFor(meta));
    assertNoneOf(b, [PLANTED.resultName]);
    expect(b.checks.verification!.checks[0].message).toContain('Grain check failed');
  });

  it('removes literals of the simple tier repair in unfenced "Previous queries" of the SQL Builder retry', () => {
    const retry =
      'Your previous queries were rejected by the join check:\n- x\n\nPrevious queries:\n' +
      `Step 1:\nSELECT a FROM t WHERE n > ${PLANTED.sqlNumber} -- ${PLANTED.comment}\nrelationshipsUsed: []\ndatasetsUsed: ["t"]` +
      '\n\nRegenerate ALL queries. Join only through the relationships listed.';
    const b = share(
      inputFor(standardMetadata(), {
        traces: [trace({ phase: 'sql_builder', purpose: 'query_generation_retry', promptMessages: [{ role: 'human', content: retry }] }, 1)],
      }),
    );
    assertNoneOf(b, [PLANTED.sqlNumber, PLANTED.comment]);
    expect(calls(b)[0].promptMessages[0].content).toContain('SELECT a FROM t WHERE n > 0');
  });

  it('removes text a reflection wrote from result rows wherever it is repeated', () => {
    const input = researchInput();
    const meta = input.message.metadata as any;
    const text = `Why did ${PLANTED.resultName} drop to ${PLANTED.resultNumber}?`;
    meta.research.brief.subQuestions.push({ id: 'sq2', text, purpose: 'follow', dependsOn: [], concepts: [] });
    input.traces = [trace({ phase: 'router', purpose: 'route', promptMessages: [{ role: 'human', content: text }] }, 1)];
    const b = share(input);
    assertNoneOf(b, [PLANTED.resultName, PLANTED.resultNumber]);
  });
});

describe('redactBundle: the investigation loop (#859)', () => {
  const purpose = `check ${PLANTED.resultName} by hand`;
  function investigated() {
    const input = researchInput();
    const meta = input.message.metadata as any;
    meta.executedQueries.push({ id: 'q9', stepId: 1, subQuestionId: 'sq1', kind: 'exploration', origin: 'model', engine: 'warehouse', dialect: 'postgresql', sql: 'SELECT region FROM t', rowCount: 2, durationMs: 4, purpose });
    meta.research.subQuestions = [
      { subQuestionId: 'sq1', investigation: { mode: 'tools', toolCalls: 4, retrieves: 1, probes: 1, submits: 2, rejected: [{ code: 'join_not_declared' }, { code: 'planted free text' }] } },
      { subQuestionId: 'sq3', investigation: { mode: 'pipeline', toolCalls: 0, retrieves: 0, probes: 0, submits: 0, rejected: [], fallback: 'pipeline', crossSource: 'pipeline' } },
    ];
    return input;
  }

  it('full: keeps the purpose of a probe, the counts and the codes', () => {
    const b = buildBundle(investigated());
    expect(() => DiagnosticBundleSchema.parse(b)).not.toThrow();
    expect(b.queries.find((q) => q.kind === 'exploration')).toMatchObject({ purpose });
    expect(b.research!.subQuestions.find((s) => s.id === 'sq1')!.investigation).toEqual({
      mode: 'tools', toolCalls: 4, retrieves: 1, probes: 1, submits: 2, rejected: ['join_not_declared', 'planted free text'], fallback: null, crossSource: null,
    });
    expect(renderBundleMarkdown(b)).toContain(`Purpose: ${purpose}`);
  });

  it('shareable: removes the purpose, whatever it says, and any code Knecta does not define', () => {
    const b = share(investigated(), []);
    expect(() => DiagnosticBundleSchema.parse(b)).not.toThrow();
    expect(isRedacted(b.queries.find((q) => q.kind === 'exploration')!.purpose as never)).toBe(true);
    const of = (id: string) => b.research!.subQuestions.find((s) => s.id === id)!.investigation;
    expect(of('sq1')).toMatchObject({ mode: 'tools', submits: 2, rejected: ['join_not_declared'] });
    expect(of('sq3')).toMatchObject({ mode: 'pipeline', fallback: 'pipeline', crossSource: 'pipeline' });
    assertNoneOf(b, [PLANTED.resultName, 'by hand', 'planted free text']);
  });

  it('leaves both out of a message without them', () => {
    const b = buildBundle(researchInput());
    expect(b.queries.some((q) => 'purpose' in q)).toBe(false);
    expect(b.research!.subQuestions.some((s) => 'investigation' in s)).toBe(false);
  });
});

describe('redactBundle: a run over connections of two engines (#649)', () => {
  it('reads an executed query in its own dialect and removes SQL that states none', () => {
    const full = buildBundle(inputFor(standardMetadata()));
    const step = full.steps.find((s) => s.sql.executed !== null)!;
    const [first] = full.queries;
    full.queries = [first, { ...first, dialect: 'snowflake', sql: `SELECT region FROM t // ${PLANTED.reviewLiteral}` }];
    const b = redactBundle(full, { sensitiveValues: [] });
    expect(b.queries[1].sql).toBe('SELECT region FROM t');
    expect(b.steps.find((s) => s.stepId === step.stepId)!.sql.executed).toEqual({ redacted: true, reason: 'unparseable' });
    full.queries = [first];
    expect(typeof redactBundle(full, { sensitiveValues: [] }).steps.find((s) => s.stepId === step.stepId)!.sql.executed).toBe('string');
  });
});

describe('period coverage (#855)', () => {
  const SENTENCE = 'There is no data for 2026-07-01 to 2026-09-30. The data for orders covers 2023-01-02 to 2026-05-31.';
  const coverage = {
    overlap: 'none',
    filters: [{ dataset: 'orders', field: 'order_date', requested: { from: '2026-07-01', to: '2026-09-30' }, covered: { min: '2023-01-02', max: '2026-05-31' }, overlap: 'none' }],
  };
  const withPeriod = () => {
    const meta = standardMetadata();
    meta.periodCoverage = coverage;
    meta.caveats = [SENTENCE];
    meta.stepResults[0].periodCoverage = coverage;
    meta.stepResults[0].emptyResultProbe = {
      ...meta.stepResults[0].emptyResultProbe,
      ranges: [{ column: 'order_date', min: '2023-01-02', max: '2026-05-31' }],
      reason: 'order_date holds dates from 2023-01-02 to 2026-05-31',
    };
    const input = inputFor(meta);
    return { ...input, message: { ...input.message, content: `${SENTENCE}\n\nNothing else.` } };
  };

  it('the full level has the overlap and the dates', () => {
    const bundle = buildBundle(withPeriod());
    expect(() => DiagnosticBundleSchema.parse(bundle)).not.toThrow();
    expect(bundle.checks.guards.periodCoverage).toEqual({
      overlap: 'none',
      reason: null,
      filters: [
        {
          dataset: 'orders',
          field: 'order_date',
          subQuestionId: null,
          overlap: 'none',
          reason: null,
          requested: '2026-07-01 to 2026-09-30',
          covered: '2023-01-02 to 2026-05-31',
        },
      ],
    });
    expect(renderBundleMarkdown(bundle)).toContain('data covers: 2023-01-02 to 2026-05-31');
  });

  // The dates themselves are not among the known values: the redaction must not depend on it
  it('the shareable level keeps the overlap and holds no date of the data', () => {
    const bundle = share(withPeriod());
    expect(() => DiagnosticBundleSchema.parse(bundle)).not.toThrow();
    expect(bundle.checks.guards.periodCoverage).toMatchObject({ overlap: 'none', filters: [{ dataset: 'orders', field: 'order_date', overlap: 'none' }] });
    expect(isRedacted(bundle.checks.guards.periodCoverage!.filters[0].requested)).toBe(true);
    expect(isRedacted(bundle.checks.guards.periodCoverage!.filters[0].covered)).toBe(true);
    assertNoneOf(bundle, ['2023-01-02', '2026-05-31', '2026-07-01', '2026-09-30']);
  });
});
