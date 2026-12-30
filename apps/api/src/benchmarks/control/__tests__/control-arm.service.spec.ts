/**
 * ControlArmService (BM.18, #255): the schema-only control arm with a fake
 * LLM provider and a fake warehouse. The warehouse fake runs the real
 * read-only validator first, as `DiscoveryService` does, so a write attempt
 * is rejected by the validator, not by the fake.
 */
import { ControlArmService } from '../control-arm.service';
import { parseControlReply } from '../control-prompt';
import { validateReadOnly } from '../../../connections/drivers/read-only-sql';
import { testAnswerModel } from '../../../../test/helpers/answer-model';

type Emit = (event: { type: string; [k: string]: any }) => void;

const DUMP = '# Schema dump, format 1\n\nTABLE knecta_bench.orders\n  order_id INTEGER\n  PRIMARY KEY (order_id)\n';
const GOOD_SQL = 'SELECT COUNT(*) AS n FROM knecta_bench.orders';

/** A reply of the fake chat model, with token usage as the providers return it. */
const reply = (content: string) => ({ content, usage_metadata: { input_tokens: 100, output_tokens: 20, total_tokens: 120 } });

function setup(opts: { replies: Array<string | Error>; badSql?: (sql: string) => string | null }) {
  const replies = [...opts.replies];
  const model = {
    invoke: jest.fn().mockImplementation(async () => {
      const next = replies.shift();
      if (next === undefined) throw new Error('the fake model was called more often than expected');
      if (next instanceof Error) throw next;
      return reply(next);
    }),
  };
  const llmService = {
    resolvePhaseConfig: jest.fn().mockResolvedValue({
      config: { model: 'fake-model' },
      info: { model: 'fake-model', reasoningEffort: 'low', temperature: undefined },
    }),
    getChatModel: jest.fn().mockResolvedValue(model),
  };
  const discoveryService = {
    validateQuery: jest.fn().mockImplementation(async (_conn: string, sql: string) => {
      validateReadOnly(sql); // throws READ_ONLY_VIOLATION, as the real path does
      const error = opts.badSql?.(sql) ?? null;
      return { data: error ? { ok: false, error } : { ok: true }, timings: { elapsedMs: 1, connectMs: 0, reused: true } };
    }),
    executeQuery: jest.fn().mockResolvedValue({
      data: { columns: ['n'], rows: [[3]], rowCount: 1, truncated: false },
      timings: { elapsedMs: 2, connectMs: 0, reused: true },
    }),
  };
  const dataAgentService = {
    persistTraces: jest.fn().mockResolvedValue(undefined),
    updateAssistantMessage: jest.fn().mockResolvedValue({}),
  };
  const prisma = { dataConnection: { findUnique: jest.fn().mockResolvedValue({ dbType: 'postgresql' }) } };
  const suiteRegistry = { load: jest.fn().mockReturnValue({ schemaDump: DUMP }) };
  const service = new ControlArmService(
    prisma as any,
    llmService as any,
    discoveryService as any,
    dataAgentService as any,
    suiteRegistry as any,
  );
  const events: Array<{ type: string; [k: string]: any }> = [];
  const onEvent: Emit = (e) => events.push(e);
  const run = () =>
    service.run({
      suiteKey: 'knecta-fixture',
      messageId: 'msg-1',
      question: 'How many orders are there?',
      connectionId: 'conn-1',
      databaseName: 'knecta_benchmark',
      model: testAnswerModel('openai', { model: 'fake-model' }),
      onEvent,
    });
  return { run, model, llmService, discoveryService, dataAgentService, suiteRegistry, events };
}

const traces = (svc: { persistTraces: jest.Mock }) => svc.persistTraces.mock.calls.flatMap((c) => c[1]);

describe('ControlArmService', () => {
  it('answers: one model call on the question and the schema dump, SQL through the dry run, then executed', async () => {
    const t = setup({ replies: [JSON.stringify({ status: 'answer', sql: GOOD_SQL })] });
    const result = await t.run();

    expect(result).toEqual({ outcome: 'answer', sql: GOOD_SQL, repaired: false, llmCalls: 1 });
    expect(t.model.invoke).toHaveBeenCalledTimes(1);
    const [messages] = t.model.invoke.mock.calls[0];
    expect(messages[0].content).toContain(DUMP.trim());
    expect(messages[1].content).toBe('How many orders are there?');
    expect(t.suiteRegistry.load).toHaveBeenCalledWith('knecta-fixture');
    // The arm's `sql` phase settings are used.
    expect(t.llmService.resolvePhaseConfig).toHaveBeenCalledWith('openai', { model: 'fake-model' }, 'sql');

    expect(t.discoveryService.validateQuery).toHaveBeenCalledWith('conn-1', GOOD_SQL, 'knecta_benchmark');
    expect(t.discoveryService.executeQuery).toHaveBeenCalledWith('conn-1', GOOD_SQL, expect.any(Number), 'knecta_benchmark');

    // Traces go to llm_traces on the trial's message.
    const written = traces(t.dataAgentService);
    expect(t.dataAgentService.persistTraces.mock.calls[0][0]).toBe('msg-1');
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ phase: 'control', purpose: 'control_sql', model: 'fake-model', promptTokens: 100, completionTokens: 20 });

    // The events a Data Agent run emits, so the executor grades both arms alike.
    const types = t.events.map((e) => e.type);
    expect(types).toEqual(['message_start', 'llm_call_start', 'llm_call_end', 'tool_start', 'tool_end', 'text', 'message_complete']);
    expect(t.events.find((e) => e.type === 'tool_end')?.result).toBe('1 rows returned');
    expect(t.dataAgentService.updateAssistantMessage).toHaveBeenCalledWith(
      'msg-1',
      expect.any(String),
      expect.objectContaining({
        benchmarkControl: { mode: 'schema_only', repaired: false },
        answerModel: { id: null, name: 'fake-model', provider: 'openai' },
        llmCallCount: 1,
      }),
      'complete',
    );
  });

  it('cannot answer: no query reaches the warehouse and the reason is recorded', async () => {
    const t = setup({ replies: ['```json\n{"status": "cannot_answer", "reason": "no weather table"}\n```'] });
    const result = await t.run();

    expect(result.outcome).toBe('cannot_answer');
    expect(t.discoveryService.validateQuery).not.toHaveBeenCalled();
    expect(t.discoveryService.executeQuery).not.toHaveBeenCalled();
    expect(t.events.some((e) => e.type === 'tool_start')).toBe(false);
    const complete = t.events.find((e) => e.type === 'message_complete');
    expect(complete?.metadata.cannotAnswer).toEqual({ reason: 'no weather table' });
    expect(traces(t.dataAgentService)).toHaveLength(1);
  });

  it('repairs invalid SQL once: one repair call, then the repaired SQL runs', async () => {
    const bad = 'SELECT COUNT(*) AS n FROM knecta_bench.order';
    const t = setup({
      replies: [JSON.stringify({ status: 'answer', sql: bad }), JSON.stringify({ status: 'answer', sql: GOOD_SQL })],
      badSql: (sql) => (sql === bad ? 'relation "knecta_bench.order" does not exist' : null),
    });
    const result = await t.run();

    expect(result).toEqual({ outcome: 'answer', sql: GOOD_SQL, repaired: true, llmCalls: 2 });
    expect(t.model.invoke).toHaveBeenCalledTimes(2);
    expect(t.model.invoke.mock.calls[1][0][0].content).toContain('relation "knecta_bench.order" does not exist');
    expect(t.discoveryService.validateQuery).toHaveBeenCalledTimes(2);
    expect(t.discoveryService.executeQuery).toHaveBeenCalledWith('conn-1', GOOD_SQL, expect.any(Number), 'knecta_benchmark');
    expect(traces(t.dataAgentService).map((x: any) => x.purpose)).toEqual(['control_sql', 'control_sql_repair']);
    // The executor's final-SQL reader sees: start(bad), error, start(repaired), end.
    expect(t.events.filter((e) => e.name === 'query_database').map((e) => e.type)).toEqual([
      'tool_start',
      'tool_error',
      'tool_start',
      'tool_end',
    ]);
  });

  it('repairs at most once: still invalid after the repair is a recorded error, never executed', async () => {
    const t = setup({
      replies: [JSON.stringify({ status: 'answer', sql: 'SELECT nope' }), JSON.stringify({ status: 'answer', sql: 'SELECT nope2' })],
      badSql: () => 'column "nope" does not exist',
    });
    const result = await t.run();

    expect(result.outcome).toBe('error');
    expect(t.model.invoke).toHaveBeenCalledTimes(2);
    expect(t.discoveryService.executeQuery).not.toHaveBeenCalled();
    const complete = t.events.find((e) => e.type === 'message_complete');
    expect(complete?.metadata.error).toMatch(/^query_failed \(validate\)/);
    expect(complete?.status).toBe('failed');
  });

  it('rejects a write attempt in the read-only validator, also when the repair writes again', async () => {
    const t = setup({
      replies: [
        JSON.stringify({ status: 'answer', sql: 'DELETE FROM knecta_bench.orders' }),
        JSON.stringify({ status: 'answer', sql: 'DROP TABLE knecta_bench.orders' }),
      ],
    });
    const result = await t.run();

    expect(result.outcome).toBe('error');
    expect(result.sql).toBeNull();
    expect(t.discoveryService.executeQuery).not.toHaveBeenCalled();
    const errors = t.events.filter((e) => e.type === 'tool_error');
    expect(errors.length).toBeGreaterThanOrEqual(1);
    const complete = t.events.find((e) => e.type === 'message_complete');
    expect(complete?.metadata.error).toMatch(/^query_failed \(validate\)/);
  });

  it('records a provider failure: the failed call is traced and the run ends with message_error', async () => {
    const t = setup({ replies: [new Error('429 rate limit exceeded')] });
    const result = await t.run();

    expect(result.outcome).toBe('error');
    const written = traces(t.dataAgentService);
    expect(written).toHaveLength(1);
    expect(written[0].error).toContain('429');
    expect(t.dataAgentService.updateAssistantMessage.mock.calls[0][2]).toMatchObject({
      answerModel: { id: null, name: 'fake-model', provider: 'openai' },
    });
    expect(t.events[t.events.length - 1]).toMatchObject({ type: 'message_error' });
    expect(t.discoveryService.validateQuery).not.toHaveBeenCalled();
  });

  it('records an unreadable reply as an error, never guessed into an answer', async () => {
    const t = setup({ replies: ['SELECT 1'] });
    const result = await t.run();
    expect(result.outcome).toBe('error');
    expect(t.discoveryService.validateQuery).not.toHaveBeenCalled();
    expect(t.events.find((e) => e.type === 'message_complete')?.metadata.error).toMatch(/^invalid_control_output/);
  });
});

describe('parseControlReply', () => {
  it('reads an answer, strips a trailing semicolon and a code fence', () => {
    expect(parseControlReply('```json\n{"status":"answer","sql":"SELECT 1;"}\n```')).toEqual({ status: 'answer', sql: 'SELECT 1' });
    expect(parseControlReply('Here you go: {"status":"answer","sql":"SELECT 2"}')).toEqual({ status: 'answer', sql: 'SELECT 2' });
  });
  it('reads cannot_answer', () => {
    expect(parseControlReply('{"status":"cannot_answer","reason":"x"}')).toEqual({ status: 'cannot_answer', reason: 'x' });
  });
  it('is invalid for anything else', () => {
    for (const text of ['', 'no json', '{"status":"answer"}', '{"status":"maybe"}', '{not json}']) {
      expect(parseControlReply(text).status).toBe('invalid');
    }
  });
});
