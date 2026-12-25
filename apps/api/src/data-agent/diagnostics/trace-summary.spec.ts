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

  // DA6.2 (#846): the tracer says why it stopped a call; the error text is no longer compared
  it('marks a call timed out from the stop the trace records, whatever its kind', () => {
    const out = summarizeTraces([
      { phase: 'router', durationMs: 1, error: llmTimeoutMessage('router', 120_000), timeout: 'idle' },
      { phase: 'router', durationMs: 1, error: llmTimeoutMessage('router', 300_000, 'total'), timeout: 'total' },
      { phase: 'router', durationMs: 1, error: llmTimeoutMessage('router', 0, 'degenerate'), timeout: 'degenerate', degenerateOutput: 2 },
      { phase: 'router', durationMs: 5, error: 'Connection reset' },
      { phase: 'router', durationMs: 5 },
    ]);
    expect(out.map((t) => t.timedOut === true)).toEqual([true, true, true, false, false]);
    expect(out.map((t) => t.failed === true)).toEqual([true, true, true, true, false]);
    expect(out[2].degenerateOutput).toBe(2);
  });

  it("marks a node's second try after an unusable reply, not a valid reply sent back by a check", () => {
    const marked = (purpose: string) => summarizeTraces([{ phase: 'x', durationMs: 1, purpose }])[0].invalidOutputRetry === true;
    for (const p of ['route_retry', 'plan_generation_retry', 'query_generation_retry', 'research_brief_retry', 'research_reflect_retry']) {
      expect(marked(p)).toBe(true);
      expect(marked(`${p} [attempts=2]`)).toBe(true);
    }
    for (const p of ['route', 'query_generation_join_check_retry', 'query_generation_requirements_retry', 'query_generation_placeholder_retry', 'query_generation_parts_retry']) {
      expect(marked(p)).toBe(false);
    }
  });

  it('gives a duration of 0 when it is missing or negative', () => {
    expect(summarizeTraces([{ phase: 'a' }, { phase: 'b', durationMs: -3 }]).map((t) => t.durationMs)).toEqual([0, 0]);
  });
});
