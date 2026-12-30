/** #819: every answer, those of MCP and of benchmark trials included, gives signs of life while it is written. */
import { Logger } from '@nestjs/common';
import { ControlArmService } from '../benchmarks/control/control-arm.service';
import { ANSWER_HEARTBEAT_INTERVAL_MS, ANSWER_STALE_MS } from '../common/jobs/job-timing';
import { DataAgentAgentService } from './agent/agent.service';
import { DataAgentService } from './data-agent.service';
import { LiveAnswersService } from './live-answers.service';
import { testAnswerModel } from '../../test/helpers/answer-model';

describe('LiveAnswersService', () => {
  let updateMany: jest.Mock;
  let live: LiveAnswersService;
  /** Heartbeats written for a message: the write is conditional on the answer being written. */
  const beats = () => updateMany.mock.calls.filter(([args]) => args.data.heartbeatAt).map(([args]) => args.where);
  const beatOf = (id: string) => ({ id, status: 'generating' });

  beforeEach(() => {
    jest.useFakeTimers();
    for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    updateMany = jest.fn().mockResolvedValue({ count: 1 });
    live = new LiveAnswersService({ dataChatMessage: { updateMany, findFirst: jest.fn().mockResolvedValue(null) } } as never);
  });
  afterEach(async () => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('writes one at once and then every interval while the work runs, and none after it', async () => {
    let finish!: (value: string) => void;
    const answer = live.whileAnswering('m1', () => new Promise<string>((resolve) => (finish = resolve)));
    await jest.advanceTimersByTimeAsync(0);
    expect(beats()).toEqual([beatOf('m1')]);
    await jest.advanceTimersByTimeAsync(ANSWER_HEARTBEAT_INTERVAL_MS * 2);
    expect(beats()).toHaveLength(3);
    finish('done');
    await expect(answer).resolves.toBe('done');
    await jest.advanceTimersByTimeAsync(ANSWER_HEARTBEAT_INTERVAL_MS * 3);
    expect(beats()).toHaveLength(3);
  });

  it('marks its signs of life as frequent ones, in the time of the database', async () => {
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    // The database is two minutes ahead of this process
    const $queryRaw = jest.fn().mockResolvedValue([{ now: new Date('2026-01-01T00:02:00Z') }]);
    live = new LiveAnswersService({ $queryRaw, dataChatMessage: { updateMany, findFirst: jest.fn().mockResolvedValue(null) } } as never);
    await live.whileAnswering('m1', async () => undefined);
    expect(updateMany).toHaveBeenCalledWith({ where: beatOf('m1'), data: { heartbeatAt: new Date('2026-01-01T00:02:00Z'), heartbeatFast: true } });
  });

  it('ends a silent answer after its own limit, and one without the mark only after the shared one', async () => {
    jest.setSystemTime(new Date('2026-01-01T00:10:00Z'));
    const findMany = jest.fn().mockResolvedValue([]);
    live = new LiveAnswersService({ dataChatMessage: { findMany, updateMany } } as never);
    await live.sweep();
    const [, [{ where }]] = findMany.mock.calls;
    expect(where.status).toBe('generating');
    expect(where.OR[0]).toEqual({ heartbeatFast: true, heartbeatAt: { lt: new Date(Date.now() - ANSWER_STALE_MS) } });
    // A version without the mark runs beside this one during an update
    expect(where.OR[1]).toEqual({ heartbeatFast: null, heartbeatAt: { lt: new Date(Date.now() - 2 * 60_000) } });
  });

  it('a drain counts the answers being written, benchmark trials left out', async () => {
    const count = jest.fn().mockResolvedValue(1);
    live = new LiveAnswersService({ dataChatMessage: { count, updateMany, findFirst: jest.fn().mockResolvedValue(null) } } as never);
    await expect(live.countBeingWritten()).resolves.toBe(0);
    let finish!: () => void;
    const answers = ['m1', 'm2'].map((id) => live.whileAnswering(id, () => new Promise<void>((resolve) => (finish = resolve))));
    await jest.advanceTimersByTimeAsync(0);
    await expect(live.countBeingWritten()).resolves.toBe(1);
    expect(count).toHaveBeenCalledWith({ where: { id: { in: ['m1', 'm2'] }, chat: { benchmarkId: null } } });
    count.mockRejectedValueOnce(new Error('down'));
    await expect(live.countBeingWritten()).resolves.toBe(2);
    finish();
    void answers;
  });

  it('stops when the work throws', async () => {
    await expect(live.whileAnswering('m1', async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await jest.advanceTimersByTimeAsync(ANSWER_HEARTBEAT_INTERVAL_MS * 3);
    expect(beats()).toHaveLength(1);
  });

  it('runs the work although the first heartbeat cannot be written', async () => {
    updateMany.mockRejectedValueOnce(new Error('down'));
    await expect(live.whileAnswering('m1', async () => 'done')).resolves.toBe('done');
  });

  it('a claim writes the first one (the web chat and MCP ask_question)', async () => {
    const claims = new DataAgentService({ dataChatMessage: { updateMany } } as never, {} as never, {} as never, {} as never);
    await expect(claims.claimMessage('m1')).resolves.toBe(true);
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { metadata: { claimed: true }, heartbeatAt: expect.any(Date) } }));
    updateMany.mockResolvedValueOnce({ count: 0 });
    await claims.claimMessage('m2');
    expect(updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { metadata: { claimed: true, mode: 'deep_research' }, heartbeatAt: expect.any(Date) } }),
    );
  });

  it('the agent runs inside it, without a claim too (a benchmark trial), and a run that throws stores its end', async () => {
    const failAnswer = jest.fn().mockResolvedValue(undefined);
    const whileAnswering = jest.spyOn(live, 'whileAnswering');
    const deps = Array.from({ length: 7 }, () => ({}) as never) as [never, never, never, never, never, never, never];
    const agent = new DataAgentAgentService(...deps, { failAnswer } as never, undefined, undefined, undefined, undefined, undefined, live);
    jest.spyOn(agent as any, 'runAgent').mockImplementation(async () => {
      expect(beats()).toEqual([beatOf('m1')]);
      throw new Error('The ontology is not ready');
    });
    await expect(agent.executeAgent('c1', 'm1', 'q', 'u1', jest.fn(), testAnswerModel())).rejects.toThrow('not ready');
    expect(whileAnswering).toHaveBeenCalledWith('m1', expect.any(Function));
    // Without this the sweep would call a failed run interrupted
    expect(failAnswer).toHaveBeenCalledWith('m1', 'setup_failed');
  });

  it.each([undefined, 'deep_research'] as const)('an answer stopped before the work began ends cancelled with no model call (mode %s)', async (mode) => {
    live = new LiveAnswersService({ dataChatMessage: { updateMany, findFirst: jest.fn().mockResolvedValue({ stopRequestedAt: new Date(), answerNowRequestedAt: null }) } } as never);
    const updateAssistantMessage = jest.fn().mockResolvedValue({});
    const dataAgent = { updateAssistantMessage, persistTraces: jest.fn().mockResolvedValue(undefined), failAnswer: jest.fn() };
    // Reading the chat, grounding or a model would fail on these
    const deps = Array.from({ length: 7 }, () => ({}) as never) as [never, never, never, never, never, never, never];
    const agent = new DataAgentAgentService(...deps, dataAgent as never, undefined, undefined, undefined, undefined, undefined, live);
    const runAgent = jest.spyOn(agent as any, 'runAgent');
    const events: any[] = [];

    const answer = agent.executeAgent('c1', 'm1', 'q', 'u1', (event) => events.push(event), testAnswerModel(), false, mode ? { mode } : {});
    await jest.runOnlyPendingTimersAsync();
    await answer;

    expect(runAgent).not.toHaveBeenCalled();
    expect(updateAssistantMessage).toHaveBeenCalledTimes(1);
    const [id, content, metadata, status] = updateAssistantMessage.mock.calls[0];
    expect([id, content, status]).toEqual(['m1', '', 'cancelled']);
    expect(metadata).toMatchObject({ llmCallCount: 0, tokensUsed: { total: 0 } });
    expect(metadata.mode).toBe(mode);
    expect(metadata.answerModel).toEqual({ id: null, name: 'test-model', provider: 'openai' });
    expect(dataAgent.failAnswer).not.toHaveBeenCalled();
    expect(events).toEqual([expect.objectContaining({ type: 'message_complete', status: 'cancelled' })]);
  });

  it('the schema-only control arm of a benchmark runs inside it', async () => {
    const service = new ControlArmService({} as never, {} as never, {} as never, {} as never, {} as never, live);
    jest.spyOn(service as any, 'answer').mockImplementation(async () => {
      await Promise.resolve();
      expect(beats()).toEqual([beatOf('m1')]);
      return 'result';
    });
    await expect(service.run({ messageId: 'm1' } as never)).resolves.toBe('result');
  });
});
