/** #1370: the tracers outside a generation run keep and send no credential either. */
import { randomBytes } from 'crypto';
import { HumanMessage } from '@langchain/core/messages';
import { z } from 'zod';
import { DataAgentTracer } from '../data-agent/agent/utils/data-agent-tracer';
import { tracedStructuredCall } from '../semantic-models/utils/traced-structured-call';

const KEY = `sk-proj-${randomBytes(24).toString('hex')}`;
const refused = () => Object.assign(new Error(`401 Incorrect API key provided: ${KEY}.`), { status: 401 });
const HIDDEN = '401 Incorrect API key provided: [hidden]';

describe('the error text of a traced call', () => {
  it('of the Data Agent: in the trace and in the event', async () => {
    const events: unknown[] = [];
    const tracer = new DataAgentTracer('m-1', 'openai', 'stub', undefined, (e) => events.push(e));

    await expect(
      tracer.trace({ phase: 'planner', purpose: 'plan', structuredOutput: false } as never, [new HumanMessage('q')], async () => Promise.reject(refused())),
    ).rejects.toThrow();

    expect(tracer.getTraces().map((t) => t.error)).toEqual([HIDDEN]);
    expect(JSON.stringify([tracer.getTraces(), events])).not.toContain(KEY);
  });

  it('of a suggestion or a draft on a semantic model', async () => {
    const create = jest.fn(async (_args: any) => ({ id: 'trace-1' }));
    const llm = { withStructuredOutput: () => ({ invoke: async () => Promise.reject(refused()) }) };

    await tracedStructuredCall({ llmTrace: { create } } as never, { warn: jest.fn() } as never, {
      modelId: 'model-1',
      llm: llm as never,
      provider: 'openai',
      info: { model: 'gpt-5.2' } as never,
      facts: [],
      phase: 'suggest',
      purpose: 'suggest_synonyms',
      schema: z.object({ a: z.string() }),
      prompt: 'p',
      what: 'synonyms',
    });

    expect(create.mock.calls[0][0].data.error).toBe(HIDDEN);
  });
});
