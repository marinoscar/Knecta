import { Logger } from '@nestjs/common';
import { createExecutorNode } from '../../nodes/executor.node';
import { buildEvidence } from '../../evidence/build-evidence';
import { runValidatedQuery } from '../../utils/validated-query';
import { dialectOf, ExecutedQueryRecorder, shareExecutedQueries } from '../recorder';
import { DataAgentService } from '../../../data-agent.service';

/**
 * DA4.20 (#353): `metadata.executedQueries` lists every statement that ran,
 * in run order, with exactly the text sent to the warehouse.
 */

const timings = { connectMs: 0, elapsedMs: 4, reused: true, pooled: true };
const SQL = 'SELECT SUM(total) AS revenue FROM orders';

function makeState(fullSql: string, extra: Record<string, unknown> = {}) {
  return {
    plan: {
      complexity: 'simple',
      intent: 'Revenue',
      metrics: [],
      dimensions: [],
      timeWindow: null,
      filters: [],
      grain: 'total',
      ambiguities: [],
      acceptanceChecks: [],
      shouldClarify: false,
      clarificationQuestions: [],
      confidenceLevel: 'high',
      steps: [{ id: 1, description: 'Sum revenue', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'x' }],
    },
    querySpecs: [{ stepId: 1, description: 'Sum revenue', fullSql, expectedColumns: [], notes: '' }],
    joinPlan: { relevantDatasets: [], joinPaths: [], notes: '' },
    stepResults: null,
    toolCalls: [],
    tokensUsed: { prompt: 0, completion: 0, total: 0 },
    databaseType: 'postgresql',
    ...extra,
  } as any;
}

function setup(discovery: any, repairText = SQL) {
  const invoke = jest.fn().mockResolvedValue({ content: repairText, usage_metadata: {} });
  const llm = { invoke, bindTools: jest.fn() };
  const emit = jest.fn();
  const tracer = { trace: jest.fn(async (_i: unknown, _m: unknown, fn: () => Promise<unknown>) => ({ response: await fn() })) };
  const node = createExecutorNode(llm, {}, discovery, { executeCode: jest.fn() } as any, 'conn', 'db', emit, tracer as any);
  return { node, emit, invoke };
}

const okResult = (rowCount = 1) => ({ data: { columns: ['revenue'], rows: Array.from({ length: rowCount }, () => [10]), rowCount, truncated: false }, timings: { ...timings, elapsedMs: 9 } });

describe('executed queries: Standard answer (DA4.20)', () => {
  it('lists the statement that ran and streams it on the tool_end of query_database', async () => {
    const discovery = { validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }), executeQuery: jest.fn().mockResolvedValue(okResult()) };
    const { node, emit } = setup(discovery);

    const result = await node(makeState(SQL));

    expect(result.executedQueries).toHaveLength(1);
    const q = result.executedQueries![0];
    expect(q).toEqual({
      id: 'q1',
      stepId: 1,
      subQuestionId: null,
      findingId: null,
      kind: 'answer',
      origin: 'model',
      engine: 'warehouse',
      dialect: 'postgresql',
      sql: SQL,
      runnableOnSource: true,
      rowCount: 1,
      truncated: false,
      durationMs: 9,
      executedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    expect(discovery.executeQuery.mock.calls[0][1]).toBe(q.sql);
    expect(result.stepResults![0].queryId).toBe('q1');
    const end = emit.mock.calls.map((c) => c[0]).find((e) => e.type === 'tool_end' && e.name === 'query_database');
    expect(end.queryId).toBe('q1');
    expect(end.executedQuery).toEqual(q);
  });

  it('records the repaired text, marked repaired, and not the text that failed its dry run', async () => {
    const discovery = {
      validateQuery: jest
        .fn()
        .mockResolvedValueOnce({ data: { ok: false, error: 'column "totl" does not exist' }, timings })
        .mockResolvedValueOnce({ data: { ok: true }, timings }),
      executeQuery: jest.fn().mockResolvedValue(okResult()),
    };
    const { node } = setup(discovery);

    const result = await node(makeState('SELECT SUM(totl) AS revenue FROM orders'));

    expect(result.executedQueries).toHaveLength(1);
    expect(result.executedQueries![0]).toMatchObject({ sql: SQL, origin: 'repaired', kind: 'answer' });
  });

  it('records nothing for a query stopped at its dry run, and records a statement that failed at the warehouse', async () => {
    const stopped = { validateQuery: jest.fn().mockResolvedValue({ data: { ok: false, error: 'syntax error' }, timings }), executeQuery: jest.fn() };
    const r1 = await setup(stopped, 'SELECT FROM').node(makeState('SELEC 1'));
    expect(r1.executedQueries).toEqual([]);
    expect(r1.stepResults![0].queryId).toBeUndefined();

    const failing = { validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }), executeQuery: jest.fn().mockRejectedValue(new Error('statement timeout')) };
    const { node, emit } = setup(failing);
    const r2 = await node(makeState(SQL));
    expect(r2.executedQueries).toHaveLength(1);
    expect(r2.executedQueries![0]).toMatchObject({ sql: SQL, kind: 'answer', rowCount: null, error: 'The database did not judge the statement: the statement timed out.' });
    const err = emit.mock.calls.map((c) => c[0]).find((e) => e.type === 'tool_error' && e.name === 'query_database' && e.queryId);
    expect(err.queryId).toBe('q1');
  });

  it('records the reconcile query as a supporting query after the answer', async () => {
    const discovery = {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
      executeQuery: jest
        .fn()
        .mockResolvedValueOnce({ data: { columns: ['store_name', 'shipping_total'], rows: [['A', 30]], rowCount: 1, truncated: false }, timings })
        .mockResolvedValueOnce({ data: { columns: ['shipping_total'], rows: [[25]], rowCount: 1, truncated: false }, timings }),
    };
    const reconcileSql = 'SELECT SUM(shipping_cost) AS shipping_total FROM orders';
    const state = makeState('SELECT 1', {
      querySpecs: [{ stepId: 1, description: 'x', fullSql: 'SELECT 1', expectedColumns: [], notes: '', measureDatasets: ['orders'], groupByColumns: ['store_name'], reconcileSql }],
      joinPlan: {
        version: 2,
        relevantDatasets: [],
        joinPaths: [],
        notes: '',
        steps: [{ stepId: 1, datasets: ['orders'], bridgeDatasets: [], fanOut: { classification: 'fan_out', measureDatasets: ['orders'], reasons: [] } }],
      },
    });
    const result = await setup(discovery).node(state);

    expect(result.executedQueries!.map((q) => [q.kind, q.origin, q.sql])).toEqual([
      ['answer', 'model', 'SELECT 1'],
      ['reconcile', 'model', reconcileSql],
    ]);
  });

  it('gives a revision new ids, so streamed ids never repeat within an answer', async () => {
    const discovery = { validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }), executeQuery: jest.fn().mockResolvedValue(okResult()) };
    const { node } = setup(discovery);
    const first = await node(makeState(SQL));
    const second = await node(makeState(SQL));
    expect(first.executedQueries![0].id).toBe('q1');
    expect(second.executedQueries!.map((q) => q.id)).toEqual(['q2']);
  });

  it('never logs a statement', async () => {
    const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) => jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined));
    const discovery = { validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }), executeQuery: jest.fn().mockResolvedValue(okResult()) };
    await setup(discovery).node(makeState("SELECT SUM(total) AS revenue FROM orders WHERE region = 'Secret West'"));
    for (const s of spies) {
      for (const call of s.mock.calls) expect(JSON.stringify(call)).not.toContain('Secret West');
      s.mockRestore();
    }
  });
});

describe('executed queries: evidence link (DA4.20)', () => {
  it('evidence queries reference the executed query ids; older step results keep step-<id>', () => {
    const base = {
      contextPack: null,
      plan: null,
      querySpecs: [{ stepId: 1, description: 'x', fullSql: SQL, expectedColumns: [], notes: '' }] as any,
      verificationReport: null,
      joinPlan: null,
      caveats: [],
      databaseType: 'postgresql',
    };
    const step = { stepId: 1, description: 'x', strategy: 'sql' as const, sqlResult: { rowCount: 1, columns: ['revenue'], data: '' } };
    expect(buildEvidence({ ...base, stepResults: [{ ...step, queryId: 'q3' }] }).queries[0].queryId).toBe('q3');
    expect(buildEvidence({ ...base, stepResults: [step] }).queries[0].queryId).toBe('step-1');
  });
});

describe('ExecutedQueryRecorder (DA4.20)', () => {
  const run = (over: Record<string, unknown> = {}) => ({ sql: 'SELECT 1', ok: true, rowCount: 1, truncated: false, durationMs: 2.4, executedAt: '2026-12-21T00:00:00.000Z', repaired: false, ...over });

  it('maps file sources to the duckdb dialect', () => {
    expect(dialectOf('s3')).toBe('duckdb');
    expect(dialectOf('azure_blob')).toBe('duckdb');
    expect(dialectOf('snowflake')).toBe('snowflake');
  });

  it('keeps code and compiled origins even when the text was repaired, and marks a combine not runnable on the source', () => {
    const rec = new ExecutedQueryRecorder('postgresql');
    expect(rec.record({ kind: 'probe', origin: 'code' }, run({ repaired: true })).origin).toBe('code');
    expect(rec.record({ kind: 'answer', origin: 'compiled', repairedOrigin: false }, run()).origin).toBe('compiled');
    const combine = rec.record({ kind: 'combine', origin: 'model', engine: 'duckdb', findingId: 'f3', standaloneSql: 'WITH finding_f1 AS (SELECT 1) SELECT * FROM finding_f1' }, run());
    expect(combine).toMatchObject({ engine: 'duckdb', dialect: 'duckdb', runnableOnSource: false, findingId: 'f3', durationMs: 2 });
    expect(combine.standaloneSql).toContain('finding_f1');
  });

  it('a failing recorder hook never changes the query outcome', async () => {
    const discovery = { validateQuery: jest.fn().mockResolvedValue({ data: { ok: true } }), executeQuery: jest.fn().mockResolvedValue(okResult()) };
    const outcome = await runValidatedQuery({
      discoveryService: discovery as any,
      connectionId: 'c',
      sql: SQL,
      repair: async () => null,
      onExecuted: () => {
        throw new Error('boom');
      },
    });
    expect(outcome.ok).toBe(true);
  });
});

describe('executed queries: share view and older messages (DA4.20)', () => {
  it('keeps sql, kind, origin and row count; drops ids, timings and errors', () => {
    const shared = shareExecutedQueries([
      { id: 'q1', stepId: 1, subQuestionId: null, findingId: null, kind: 'answer', origin: 'repaired', engine: 'warehouse', dialect: 'postgresql', sql: SQL, runnableOnSource: true, rowCount: 3, truncated: false, durationMs: 9, executedAt: 'x', error: 'e' },
      { id: 'q2', kind: 'combine', origin: 'model', sql: 'SELECT * FROM finding_a', runnableOnSource: false, standaloneSql: 'WITH finding_a AS (SELECT 1) SELECT * FROM finding_a', rowCount: 1 },
      { id: 'q3', kind: 'nonsense', origin: 'model', sql: 'x' },
      { id: 'q4', kind: 'exploration', origin: 'model', sql: 'SELECT 1', rowCount: 1, subQuestionId: 'sq1', purpose: 'look at the statuses' },
    ]);
    expect(shared).toEqual([
      { sql: SQL, kind: 'answer', origin: 'repaired', rowCount: 3, runnableOnSource: true },
      { sql: 'SELECT * FROM finding_a', kind: 'combine', origin: 'model', rowCount: 1, runnableOnSource: false, standaloneSql: 'WITH finding_a AS (SELECT 1) SELECT * FROM finding_a' },
      { sql: 'SELECT 1', kind: 'exploration', origin: 'model', rowCount: 1, purpose: 'look at the statuses' },
    ]);
  });

  it('leaves a message stored before executedQueries unchanged on the share view', () => {
    expect(shareExecutedQueries(undefined)).toBeNull();
    const service = Object.create(DataAgentService.prototype) as any;
    const older = { role: 'assistant', content: 'a', status: 'complete', createdAt: new Date(0), metadata: { plan: { steps: [] } } };
    expect(service.sanitizeMessageForShare(older).metadata).toEqual({ plan: { steps: [] } });
    const newer = { ...older, metadata: { executedQueries: [{ id: 'q1', kind: 'answer', origin: 'model', sql: SQL, rowCount: 1, durationMs: 3, executedAt: 'x' }] } };
    expect(service.sanitizeMessageForShare(newer).metadata.executedQueries).toEqual([{ sql: SQL, kind: 'answer', origin: 'model', rowCount: 1 }]);
  });
});
