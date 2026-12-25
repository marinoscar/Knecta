import { AiUsageCallbackHandler } from '../../src/ai-usage/ai-usage-callback';
import { AiUsageRecorder } from '../../src/ai-usage/ai-usage-recorder';
import { StubChatModel } from '../../src/data-agent/agent/utils/__tests__/stub-chat-model';

/** A chat model whose calls are recorded as `LlmService` records them, and the rows they write to `ai_usage_events`. */
export function recordedChatModel() {
  const rows: any[] = [];
  const recorder = new AiUsageRecorder({ aiUsageEvent: { create: async ({ data }: any) => void rows.push(data) } } as any);
  const model = new AiUsageCallbackHandler('openai', 'gpt-5-mini', recorder).attachTo(new StubChatModel({ replies: {} }));
  /** One call answered at once and one streamed: two rows. */
  const callTwice = async () => {
    await model.invoke('q');
    for await (const chunk of await model.stream('q')) void chunk;
  };
  /** Who, what and where of each row. */
  const attribution = () =>
    rows.map(({ userId, feature, countsTowardCap, sourceType, sourceId }) => ({ userId, feature, countsTowardCap, sourceType, sourceId }));
  return { rows, model, callTwice, attribution };
}
