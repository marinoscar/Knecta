/**
 * DA4.12 (#345): the combine step's pure parts and the DuckDB combine over a
 * real in-memory DuckDB session (memory and thread limits, lock-down).
 */
import { DuckDBSession } from '../../../connections/drivers/duckdb.util';
import { ResearchBudget } from './budget';
import {
  buildDependencyContext,
  checkCombineTables,
  combineFindings,
  composeStandaloneSql,
  findingTableName,
  inferColumnType,
  pushDownFailedValidation,
  sqlFromReply,
  type CombineDependency,
  type CombineDeps,
  type CombineSession,
} from './combine';
import type { ResearchLimits, ResearchSubQuestion } from './types';
import { SqlErrorLog } from '../../diagnostics/sql-error-log';

const LIMITS: ResearchLimits = {
  maxSubQuestions: 8,
  maxQueries: 20,
  maxLlmCalls: 40,
  maxConceptToolCalls: 15,
  maxDurationSeconds: 300,
  maxParallel: 3,
  budgetUsd: 2,
  intermediateRowCap: 10000,
};

const SQ: ResearchSubQuestion = { id: 'sq3', text: 'How did orders change by segment?', purpose: 'change', dependsOn: ['sq1', 'sq2'], concepts: ['Order'] };

function dep(id: string, columns: string[], rows: unknown[][], opts: { truncated?: boolean; engine?: 'warehouse' | 'duckdb' } = {}): CombineDependency {
  return {
    subQuestionId: id,
    findingId: id.replace('sq', 'f'),
    text: `step ${id}`,
    sql: `SELECT segment, COUNT(*) AS n FROM orders_${id} GROUP BY segment`,
    engine: opts.engine ?? 'warehouse',
    data: { columns, rows, rowCount: rows.length, truncated: opts.truncated ?? false },
  };
}

const SQ1 = dep('sq1', ['segment', 'orders_2023'], [['Consumer', 10], ['Corporate', 5], ["Home'Office", 2]]);
const SQ2 = dep('sq2', ['segment', 'orders_2024'], [['Consumer', 14], ['Corporate', 4], ["Home'Office", 7]]);

const raw = { usage_metadata: { input_tokens: 100, output_tokens: 20, total_tokens: 120 } };

/** A stub model: replies in order. */
function model(...replies: string[]) {
  const queue = [...replies];
  return { invoke: jest.fn(async () => ({ content: queue.shift() ?? '', ...raw })) };
}

/** A pass-through tracer, as `budget.wrapTracer` would call it. */
const tracer = { trace: async (_i: unknown, _m: unknown, fn: () => Promise<unknown>) => ({ response: await fn(), trace: {} }) } as any;

function setup(opts: { write: string[]; repair?: string[]; openSession?: () => Promise<CombineSession>; validate?: jest.Mock } = { write: [] }) {
  const events: any[] = [];
  const budget = new ResearchBudget(LIMITS);
  const counter = { queries: 0, llmCalls: 0 };
  const writeLlm = model(...opts.write);
  const repairLlm = model(...(opts.repair ?? []));
  const sessions: Array<CombineSession & { ran: string[] }> = [];
  const open =
    opts.openSession ??
    (async () => {
      const real = await DuckDBSession.createInMemory();
      const ran: string[] = [];
      const s = {
        ran,
        exec: (sql: string) => real.exec(sql),
        query: (sql: string) => real.query(sql),
        queryCapped: (sql: string, limit: number) => {
          ran.push(sql);
          return real.queryCapped(sql, limit);
        },
        lockDown: () => real.lockDown(),
        close: () => real.close(),
      };
      sessions.push(s);
      return s;
    });
  const validateQuery = opts.validate ?? jest.fn(async () => ({ data: { ok: true } }));
  const deps: CombineDeps = {
    writeLlm,
    repairLlm,
    tracer,
    emit: (e) => events.push(e),
    budget,
    counter,
    openSession: jest.fn(open),
    warehouse: { discoveryService: { validateQuery }, connectionId: 'conn-1', databaseName: 'db' },
  };
  return { deps, events, budget, counter, writeLlm, repairLlm, sessions, validateQuery };
}

describe('combine helpers (DA4.12)', () => {
  it('names finding tables finding_<id>', () => {
    expect(findingTableName('sq1')).toBe('finding_sq1');
    expect(findingTableName('sq-2')).toBe('finding_sq_2');
  });

  it('builds the push-down section with each dependency as a named CTE', () => {
    const text = buildDependencyContext([SQ1, SQ2]);
    expect(text).toContain('### finding_sq1: step sq1');
    expect(text).toContain('Columns: segment, orders_2023 (3 rows)');
    expect(text).toContain(SQ1.sql);
    expect(text).toContain('WITH finding_sq1 AS');
    expect(buildDependencyContext([])).toBe('');
  });

  it.each([
    ['SELECT * FROM finding_sq1 a JOIN finding_sq2 b USING (segment)', null],
    ['WITH x AS (SELECT * FROM finding_sq1) SELECT * FROM x', null],
    ['SELECT * FROM finding_sq1 JOIN orders o ON true', /reads orders/],
    ['SELECT * FROM main.finding_sq1', null],
    ['SELECT * FROM knecta_bench.finding_sq1', /reads knecta_bench\.finding_sq1/],
    ["SELECT * FROM read_csv('/etc/passwd')", /read_csv/],
    ["SELECT * FROM 'data.parquet'", /reads a file/],
    ['SELECT 1', /reads none/],
  ])('checks the tables of %s', (sql, expected) => {
    const problem = checkCombineTables(sql, ['finding_sq1', 'finding_sq2']);
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toMatch(expected);
  });

  it('infers typed columns from the result values', () => {
    expect(inferColumnType([1, 2, null])).toBe('BIGINT');
    expect(inferColumnType([BigInt(3), 4])).toBe('BIGINT');
    expect(inferColumnType(['12.50', '3.125', null])).toBe('DECIMAL(38,3)');
    expect(inferColumnType(['12', '3'])).toBe('BIGINT');
    expect(inferColumnType([1.5, 2])).toBe('DOUBLE');
    expect(inferColumnType(['00123', '45'])).toBe('VARCHAR');
    expect(inferColumnType(['2024-01-01', '2024-02-29'])).toBe('DATE');
    expect(inferColumnType([new Date(0)])).toBe('TIMESTAMP');
    expect(inferColumnType([true, false])).toBe('BOOLEAN');
    expect(inferColumnType([null, null])).toBe('VARCHAR');
    expect(inferColumnType(['a', 1])).toBe('VARCHAR');
  });

  it('reads SQL from a fenced reply', () => {
    expect(sqlFromReply('```sql\nSELECT 1;\n```')).toBe('SELECT 1');
    expect(sqlFromReply('SELECT 2')).toBe('SELECT 2');
  });

  it('composes the standalone statement with the dependencies as CTEs, merging a WITH', () => {
    const inputs = [{ tableName: 'finding_sq1', sql: 'SELECT 1 AS a;' }];
    expect(composeStandaloneSql(inputs, 'SELECT a FROM finding_sq1')).toBe('WITH finding_sq1 AS (\nSELECT 1 AS a\n)\nSELECT a FROM finding_sq1');
    expect(composeStandaloneSql(inputs, 'WITH x AS (SELECT a FROM finding_sq1) SELECT * FROM x')).toBe(
      'WITH finding_sq1 AS (\nSELECT 1 AS a\n),\nx AS (SELECT a FROM finding_sq1) SELECT * FROM x',
    );
    expect(composeStandaloneSql(inputs, 'WITH RECURSIVE r AS (SELECT 1) SELECT * FROM r')).toBeNull();
  });

  it('detects a push-down that failed validation twice', () => {
    expect(pushDownFailedValidation({ stepResults: [{ failedStage: 'validate' }], routing: null, stoppedBy: null })).toBe(true);
    expect(pushDownFailedValidation({ stepResults: [{ failedStage: 'execute' }], routing: null, stoppedBy: null })).toBe(false);
    expect(pushDownFailedValidation({ stepResults: [], routing: { escalated: true, violations: ['dry run failed'] }, stoppedBy: null })).toBe(true);
    expect(pushDownFailedValidation({ stepResults: [], routing: { escalated: true }, stoppedBy: null })).toBe(false);
    expect(pushDownFailedValidation({ stepResults: [{ sqlResult: {}, failedStage: 'validate' }], routing: null, stoppedBy: null })).toBe(false);
    expect(
      pushDownFailedValidation({ stepResults: [{ failedStage: 'validate' }], routing: null, stoppedBy: { cap: 'user', limit: null, used: null, message: '' } }),
    ).toBe(false);
  });
});

describe('combineFindings over real DuckDB (DA4.12)', () => {
  const COMBINE = 'SELECT a.segment, b.orders_2024 - a.orders_2023 AS change FROM finding_sq1 a JOIN finding_sq2 b USING (segment) ORDER BY a.segment';

  it('registers complete typed tables, locks the session and runs one statement', async () => {
    const { deps, events, counter, budget, validateQuery } = setup({ write: ['```sql\n' + COMBINE + '\n```'] });
    const out = await combineFindings({ subQuestion: SQ, dependencies: [SQ1, SQ2], rowCap: 500, reason: 'push_down_failed_validation' }, deps);

    expect(out.error).toBeUndefined();
    expect(out.data).toEqual({
      columns: ['segment', 'change'],
      rows: [['Consumer', 4], ['Corporate', -1], ["Home'Office", 5]],
      rowCount: 3,
      truncated: false,
    });
    expect(out.combine).toMatchObject({
      mode: 'duckdb',
      reason: 'push_down_failed_validation',
      inputs: [
        { subQuestionId: 'sq1', tableName: 'finding_sq1', engine: 'warehouse', rowCount: 3 },
        { subQuestionId: 'sq2', tableName: 'finding_sq2', engine: 'warehouse', rowCount: 3 },
      ],
      query: { kind: 'combine', engine: 'duckdb', dialect: 'duckdb', origin: 'model', sql: COMBINE, runnableOnSource: false, rowCount: 3, truncated: false },
    });
    // Every input ran on the warehouse: the same computation as one statement, dry-run there
    expect(out.combine.query!.standaloneSql).toBe(composeStandaloneSql(out.combine.inputs, COMBINE));
    expect(validateQuery).toHaveBeenCalledWith('conn-1', out.combine.query!.standaloneSql, 'db');
    expect(counter.queries).toBe(1);
    expect(budget.queries).toBe(1);
    expect(events.map((e) => `${e.type}:${e.phase}`)).toEqual([
      'phase_start:research_combine',
      'tool_start:research_combine',
      'tool_end:research_combine',
      'token_update:research_combine',
      'phase_complete:research_combine',
    ]);
  });

  it('gives a note, not standaloneSql, when a dependency came from DuckDB', async () => {
    const { deps, validateQuery } = setup({ write: [COMBINE] });
    const out = await combineFindings(
      { subQuestion: SQ, dependencies: [SQ1, { ...SQ2, engine: 'duckdb' }], rowCap: 500, reason: 'dependency_from_duckdb' },
      deps,
    );
    expect(out.data?.rowCount).toBe(3);
    expect(out.combine.query!.standaloneSql).toBeUndefined();
    expect(out.combine.query!.note).toMatch(/cannot run on the database as one statement/);
    expect(validateQuery).not.toHaveBeenCalled();
  });

  it('refuses a truncated dependency with input_truncated: no session, no model call, no query', async () => {
    const { deps, writeLlm, budget } = setup({ write: [COMBINE] });
    const out = await combineFindings(
      { subQuestion: SQ, dependencies: [SQ1, { ...SQ2, data: { ...SQ2.data, truncated: true } }], rowCap: 500, reason: 'push_down_failed_validation' },
      deps,
    );
    expect(out.refused).toEqual({ reason: 'input_truncated', detail: expect.stringContaining('sq2') });
    expect(out.data).toBeNull();
    expect(out.combine.query).toBeUndefined();
    expect(deps.openSession).not.toHaveBeenCalled();
    expect(writeLlm.invoke).not.toHaveBeenCalled();
    expect(budget.queries).toBe(0);
  });

  it('rejects a statement that names another table before it runs, also after the repair', async () => {
    const bad = 'SELECT * FROM finding_sq1 JOIN knecta_bench.orders o ON true';
    const { deps, sessions, repairLlm, budget, events } = setup({ write: [bad], repair: ['SELECT * FROM orders'] });
    const out = await combineFindings({ subQuestion: SQ, dependencies: [SQ1, SQ2], rowCap: 500, reason: 'push_down_failed_validation' }, deps);

    expect(out.data).toBeNull();
    expect(out.error).toMatch(/failed validation twice: the statement reads orders/);
    expect(out.combine.query).toMatchObject({ origin: 'repaired', sql: 'SELECT * FROM orders', rowCount: null });
    expect(repairLlm.invoke).toHaveBeenCalledTimes(1);
    expect(String((repairLlm.invoke.mock.calls[0] as any[])[0].at(-1).content)).toContain('knecta_bench.orders');
    // Nothing ran on the session, and nothing was counted
    expect(sessions[0].ran).toEqual([]);
    expect(budget.queries).toBe(0);
    expect(events.filter((e) => e.type === 'tool_start')).toHaveLength(0);
  });

  it('repairs once after a failed dry run, then runs the repaired statement', async () => {
    const { deps, repairLlm } = setup({
      write: ['SELECT segment, orders_2025 FROM finding_sq1'],
      repair: ['```sql\nSELECT segment, orders_2023 FROM finding_sq1 ORDER BY segment\n```'],
    });
    const out = await combineFindings({ subQuestion: SQ, dependencies: [SQ1], rowCap: 500, reason: 'push_down_failed_validation' }, deps);
    expect(repairLlm.invoke).toHaveBeenCalledTimes(1);
    expect(out.combine.query).toMatchObject({ origin: 'repaired', rowCount: 3 });
    expect(out.data?.columns).toEqual(['segment', 'orders_2023']);
  });

  it('cannot read a local file even past the table check: the session is locked down', async () => {
    const session = await DuckDBSession.createInMemory();
    try {
      await session.lockDown();
      await expect(session.query("SELECT * FROM read_csv('/etc/hostname')")).rejects.toThrow();
    } finally {
      await session.close();
    }
  });

  it('records the model saying the tables cannot answer the step', async () => {
    const { deps, budget } = setup({ write: ['CANNOT_COMBINE: the step needs store data'] });
    const out = await combineFindings({ subQuestion: SQ, dependencies: [SQ1], rowCap: 500, reason: 'dependency_from_duckdb' }, deps);
    expect(out.cannotCombine).toBe('the step needs store data');
    expect(out.data).toBeNull();
    expect(budget.queries).toBe(0);
  });

  it('cuts the combined result at its row cap and says so', async () => {
    const { deps } = setup({ write: ['SELECT * FROM finding_sq1 ORDER BY segment'] });
    const out = await combineFindings({ subQuestion: SQ, dependencies: [SQ1], rowCap: 2, reason: 'push_down_failed_validation' }, deps);
    expect(out.data).toMatchObject({ rowCount: 2, truncated: true });
    expect(out.combine.query).toMatchObject({ rowCount: 2, truncated: true });
  });

  it('stops without running when the query budget is used up', async () => {
    const { deps, budget, writeLlm } = setup({ write: [COMBINE] });
    budget.queries = LIMITS.maxQueries;
    const out = await combineFindings({ subQuestion: SQ, dependencies: [SQ1, SQ2], rowCap: 500, reason: 'push_down_failed_validation' }, deps);
    expect(out.stoppedBy?.cap).toBe('maxQueries');
    expect(writeLlm.invoke).not.toHaveBeenCalled();
  });
});

describe('combineFindings: recorded SQL errors (DIAG2.2, #544)', () => {
  const input = { subQuestion: SQ, dependencies: [SQ1], rowCap: 500, reason: 'push_down_failed_validation' as const };

  it('records the error a repair replaced', async () => {
    const { deps } = setup({
      write: ['SELECT segment, orders_2025 FROM finding_sq1'],
      repair: ['```sql\nSELECT segment, orders_2023 FROM finding_sq1\n```'],
    });
    const log = new SqlErrorLog();
    await combineFindings(input, { ...deps, sqlErrors: log });
    expect(log.list()).toEqual([
      {
        kind: 'combine', stepId: null, subQuestionId: 'sq3', queryId: null, attempt: 'first', stage: 'validate',
        engine: 'duckdb', category: 'unknown_column', engineCode: null, identifiers: [],
      },
    ]);
  });

  it('records both errors when the repaired statement is refused too', async () => {
    const { deps } = setup({ write: ['SELECT * FROM orders'], repair: ['SELECT FROM WHERE'] });
    const log = new SqlErrorLog();
    await combineFindings(input, { ...deps, sqlErrors: log });
    expect(log.list().map((e) => [e.attempt, e.stage])).toEqual([['first', 'validate'], ['final', 'validate']]);
    expect(log.list()[0].category).toBe('unknown_table');
  });
});

describe('combineFindings: the time limit (#686)', () => {
  // 8 * 10^12 rows: hours of work, if nothing stops it
  const LONG = 'SELECT SUM(a.n * b.n + c.n) AS s FROM finding_sq1 a CROSS JOIN finding_sq1 b CROSS JOIN finding_sq1 c';
  const big = { ...SQ1, data: { columns: ['n'], rows: Array.from({ length: 20_000 }, (_, i) => [i]), rowCount: 20_000, truncated: false } };
  const input = { subQuestion: SQ, dependencies: [big], rowCap: 500, reason: 'push_down_failed_validation' as const };
  const killable = () => DuckDBSession.createInMemory({ killable: true });

  it('fails the combine, also when its statement was the last the run may send', async () => {
    const { deps, budget, repairLlm, validateQuery } = setup({ write: [LONG], openSession: killable });
    budget.queries = LIMITS.maxQueries - 1;
    const out = await combineFindings(input, { ...deps, statementTimeoutMs: 1_000 });
    expect(out).toMatchObject({ data: null, error: 'the combine statement passed its time limit' });
    expect(out.stoppedBy).toBeUndefined();
    expect(out.combine.query?.error).toBe('the combine statement passed its time limit');
    expect(repairLlm.invoke).not.toHaveBeenCalled();
    expect(validateQuery).not.toHaveBeenCalled();
  });

  it('never runs past the end of the run, which is then what stopped it', async () => {
    const { deps, repairLlm } = setup({ write: [LONG], openSession: killable });
    const budget = new ResearchBudget({ ...LIMITS, maxDurationSeconds: 2 });
    const started = Date.now();
    const out = await combineFindings(input, { ...deps, budget });
    expect(out.stoppedBy?.cap).toBe('maxDurationSeconds');
    expect(out.error).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(repairLlm.invoke).not.toHaveBeenCalled();
  });

  it('"Answer now" stops the statement in flight (#847)', async () => {
    const { deps, repairLlm } = setup({ write: [LONG], openSession: killable });
    const run = new AbortController();
    const budget = new ResearchBudget(LIMITS, { signal: run.signal });
    const started = Date.now();
    const pending = combineFindings(input, { ...deps, budget });
    setTimeout(() => run.abort(), 1_500);
    const out = await pending;
    expect(out.stoppedBy?.cap).toBe('user');
    expect(out.data).toBeNull();
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(repairLlm.invoke).not.toHaveBeenCalled();
  });
});
