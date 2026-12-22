import { summarizeTraces } from './trace-summary';
import { tracePurposeForRow } from '../data-agent.service';
import { llmTimeoutMessage } from '../agent/utils/activity';

describe('summarizeTraces', () => {
  it('returns nothing for no traces or a trace without a phase', () => {
    expect(summarizeTraces(undefined)).toEqual([]);
    expect(summarizeTraces(null)).toEqual([]);
    expect(summarizeTraces([{} as never])).toEqual([]);
  });

  it('copies phase, step, duration and flags only: no prompt, reply, purpose or error text', () => {
    const out = summarizeTraces([
      {
        phase: 'executor',
        stepId: 2,
        durationMs: 50,
        purpose: 'PRIVATE_PURPOSE',
        error: 'PRIVATE_ERROR',
        promptMessages: [{ role: 'user', content: 'PRIVATE_PROMPT' }],
        responseContent: 'PRIVATE_REPLY',
      } as never,
    ]);
    expect(out).toEqual([{ phase: 'executor', stepId: 2, durationMs: 50, failed: true }]);
    expect(JSON.stringify(out)).not.toContain('PRIVATE');
  });

  it('reads attempts and the streaming fallback from a collected trace', () => {
    expect(summarizeTraces([{ phase: 'router', durationMs: 1, attempts: 3, streamFallback: 'stream_error' }])).toEqual([
      { phase: 'router', durationMs: 1, attempts: 3, streamFallback: 'stream_error' },
    ]);
  });

  it('reads the [stream_fallback=...] and [attempts=N] markers of a stored purpose', () => {
    const purpose = tracePurposeForRow({ purpose: 'route', streamFallback: 'not_streamed', attempts: 2 });
    expect(summarizeTraces([{ phase: 'router', durationMs: 1, purpose }])).toEqual([
      { phase: 'router', durationMs: 1, attempts: 2, streamFallback: 'not_streamed' },
    ]);
    expect(summarizeTraces([{ phase: 'router', durationMs: 1, purpose: 'route [attempts=4]' }])).toEqual([
      { phase: 'router', durationMs: 1, attempts: 4 },
    ]);
    expect(summarizeTraces([{ phase: 'router', durationMs: 1, purpose: 'x [stream_fallback=stream_error]' }])).toEqual([
      { phase: 'router', durationMs: 1, streamFallback: 'stream_error' },
    ]);
    // a single request and an unmarked or unknown value add nothing
    expect(summarizeTraces([{ phase: 'router', durationMs: 1, purpose: 'attempts=5 [attempts=1] [stream_fallback=other]' }])).toEqual([
      { phase: 'router', durationMs: 1 },
    ]);
  });

  it('marks a call timed out only when its error is exactly the time limit message of its phase', () => {
    const timeoutMessage = (phase: string) => llmTimeoutMessage(phase, 120_000);
    const out = summarizeTraces(
      [
        { phase: 'router', durationMs: 120_000, error: llmTimeoutMessage('router', 120_000) },
        { phase: 'router', durationMs: 5, error: 'Connection reset' },
        { phase: 'router', durationMs: 5 },
      ],
      { timeoutMessage },
    );
    expect(out.map((t) => t.timedOut === true)).toEqual([true, false, false]);
    expect(out.map((t) => t.failed === true)).toEqual([true, true, false]);
  });

  it('marks no call timed out without a time limit message', () => {
    const error = llmTimeoutMessage('router', 1000);
    expect(summarizeTraces([{ phase: 'router', durationMs: 1, error }])[0].timedOut).toBeUndefined();
    expect(summarizeTraces([{ phase: 'router', durationMs: 1, error }], { timeoutMessage: () => null })[0].timedOut).toBeUndefined();
  });

  it('gives a duration of 0 when it is missing or negative', () => {
    expect(summarizeTraces([{ phase: 'a' }, { phase: 'b', durationMs: -3 }]).map((t) => t.durationMs)).toEqual([0, 0]);
  });
});
