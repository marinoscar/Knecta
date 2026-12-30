/**
 * The stream of a run (#821) follows it: the run records its usage (BM.19,
 * #256) and its end itself, and the stream tells both.
 */
import { Logger } from '@nestjs/common';
import { AgentStreamController } from './agent-stream.controller';
import { ContextExceedsModelWindowError } from './context/context-window';
import { INTERNAL_FAILURE } from './runs/run-steps';
import { startedRun, type AgentCall } from './runs/__tests__/helpers/run-store';
import { asAdmin } from '../../test/helpers/people';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';

const READER = asAdmin('u1') as RequestUser;

const call = (input: number, output: number) => ({
  generations: [[{ message: { usage_metadata: { input_tokens: input, output_tokens: output } } }]],
});
/** Two LLM calls of the run, as LangChain reports them to every callback. */
const twoCalls = async ({ callbacks }: AgentCall) => {
  for (const cb of callbacks) {
    await cb.handleLLMEnd?.(call(100, 10));
    await cb.handleLLMEnd?.(call(50, 5));
  }
};
const saved = (row: any, data: Record<string, unknown> = {}) =>
  Object.assign(row, { status: 'completed', semanticModelId: 'm', completedAt: new Date(), ...data });

function reader() {
  const raw: any = {
    writableEnded: false,
    writeHead: jest.fn(),
    write: jest.fn(),
    on: jest.fn((name: string, handler: () => void) => void (raw[name] = handler)),
    end: jest.fn(() => void (raw.writableEnded = true)),
  };
  const events = (): any[] =>
    raw.write.mock.calls
      .map(([chunk]: [unknown]) => String(chunk))
      .filter((s: string) => s.startsWith('data: '))
      .map((s: string) => JSON.parse(s.slice(6)));
  return { res: { hijack: jest.fn(), raw } as any, raw, events };
}

async function followed(work: (call: AgentCall) => Promise<unknown>) {
  const t = await startedRun(work);
  const controller = new AgentStreamController(t.service, t.jobs);
  const { res, raw, events } = reader();
  await controller.streamAgentRun('run-1', READER, res);
  return { ...t, controller, raw, sent: events() };
}

beforeEach(() => {
  for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('the token usage of a run', () => {
  it('is on the row when the run completes', async () => {
    const { row } = await followed(async (t) => {
      await twoCalls(t);
      saved(t.row);
    });
    expect(row).toMatchObject({
      status: 'completed',
      promptTokens: 150,
      completionTokens: 15,
      totalTokens: 165,
      cachedTokens: null,
      llmCalls: 2,
      llmProvider: 'anthropic',
      llmModel: 'claude-sonnet-5-5',
    });
  });

  it('is there when the run fails too', async () => {
    const { row } = await followed(async (t) => {
      await twoCalls(t);
      throw new Error('model refused');
    });
    expect(row).toMatchObject({ status: 'failed', errorMessage: INTERNAL_FAILURE, promptTokens: 150, llmCalls: 2 });
  });
});

describe('a context that does not fit (SMC.7)', () => {
  it('fails the run, and run_error has the code and the numbers', async () => {
    const details = { phase: 'describe', model: 'gpt-4o', contextTokens: 200_000, promptTokens: 201_000, modelWindowTokens: 128_000, refusedByProvider: false };
    const { row, sent } = await followed(async () => Promise.reject(new ContextExceedsModelWindowError(details as any)));
    expect(sent.at(-1)).toEqual({
      type: 'run_error',
      message: expect.stringContaining('does not fit'),
      code: 'context_exceeds_model_window',
      details,
      report: expect.objectContaining({ outcome: 'failed' }),
    });
    expect(row).toMatchObject({ status: 'failed', errorMessage: expect.stringContaining('does not fit') });
  });
});

describe('the end of a run (SMQ.2)', () => {
  it('is run_error with the report when the graph failed the run', async () => {
    const report = { version: 1, outcome: 'failed', validation: { fatal: ['x'] } };
    const message = 'Structural validation found 1 fatal issue(s): x';
    const { sent } = await followed(async ({ row }) => {
      Object.assign(row, { status: 'failed', errorMessage: message, completedAt: new Date(), report });
      return { datasets: [{}], validation: { fatal: ['x'] } };
    });
    expect(sent.some((e) => e.type === 'run_complete')).toBe(false);
    expect(sent.at(-1)).toEqual({ type: 'run_error', message, report, code: 'model_invalid' });
  });

  it('is run_complete with the failed tables of the report', async () => {
    const report = { version: 1, outcome: 'completed_with_warnings', datasets: { failed: [{ table: 's.t2', reasonCode: 'llm_error', message: 'm' }] } };
    const { sent, raw } = await followed(async ({ row }) => saved(row, { report }));
    expect(sent.at(-1)).toMatchObject({ type: 'run_complete', semanticModelId: 'm', failedTables: ['s.t2'], report });
    expect(raw.end).toHaveBeenCalled();
  });

  it('is told at once to a reader who comes after it', async () => {
    const { controller, agent } = await followed(async ({ row }) => saved(row));
    const late = reader();
    await controller.streamAgentRun('run-1', READER, late.res);
    expect(late.events().map((e) => e.type)).toEqual(['run_start', 'run_progress', 'run_complete']);
    expect(agent.createAgentGraph).toHaveBeenCalledTimes(1);
  });
});

describe('a cancelled run (SMQ.14)', () => {
  it('ends with run_cancelled, not run_complete, when it was cancelled before it ended', async () => {
    const { sent } = await followed(async ({ row }) => Object.assign(row, { status: 'cancelled', completedAt: new Date() }));
    expect(sent.some((e) => e.type === 'run_complete')).toBe(false);
    expect(sent.at(-1).type).toBe('run_cancelled');
  });

  it('stops the graph and is never marked failed', async () => {
    let signal: AbortSignal | undefined;
    const t = await startedRun((run) => {
      signal = run.signal;
      return new Promise((_resolve, reject) => run.signal.addEventListener('abort', () => reject(new Error('Aborted'))));
    });
    const { res, raw, events } = reader();
    const stream = new AgentStreamController(t.service, t.jobs).streamAgentRun('run-1', READER, res);
    await new Promise((resolve) => setImmediate(resolve));
    await t.service.cancelRun('run-1', asAdmin('u1'));
    await stream;
    expect(signal?.aborted).toBe(true);
    expect(t.row).toMatchObject({ status: 'cancelled', llmCalls: 0 });
    expect(events().at(-1).type).toBe('run_cancelled');
    expect(raw.end).toHaveBeenCalled();
  });
});
