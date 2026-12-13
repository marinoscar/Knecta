/**
 * The SSE route for Data Agent answers (DA2.10): unbuffered, and every agent
 * event (including message_chunk and step_result) is written as it happens.
 */
import { AgentStreamController } from './agent-stream.controller';

function fakeReply() {
  const writes: string[] = [];
  const raw = {
    writableEnded: false,
    writeHead: jest.fn(),
    write: jest.fn((chunk: string) => writes.push(chunk)),
    end: jest.fn(function (this: any) {
      raw.writableEnded = true;
    }),
  };
  const reply = { hijack: jest.fn(), raw } as any;
  return { reply, raw, writes };
}

describe('AgentStreamController', () => {
  const chatId = '00000000-0000-0000-0000-000000000001';
  const messageId = '00000000-0000-0000-0000-000000000002';

  it('disables proxy buffering and forwards streamed events in order', async () => {
    const dataAgentService = {
      findChatById: jest.fn().mockResolvedValue({ id: chatId, llmProvider: null }),
      claimMessage: jest.fn().mockResolvedValue(true),
      getLastUserMessage: jest.fn().mockResolvedValue({ content: 'Revenue by month?' }),
    };
    const agentService = {
      executeAgent: jest.fn(async (_c, _m, _q, _u, emit: (e: object) => void) => {
        emit({ type: 'step_result', stepId: 1, columns: ['m'], rows: [['Jan']], rowCount: 1, truncated: false });
        emit({ type: 'message_chunk', content: 'Hel' });
        emit({ type: 'message_chunk', content: 'lo' });
        emit({ type: 'text', content: 'Hello' });
        emit({ type: 'message_complete', content: 'Hello', metadata: {} });
      }),
    };
    const settings = { getSettings: jest.fn().mockResolvedValue({ features: {}, agentConfigs: {} }) };
    const controller = new AgentStreamController(dataAgentService as any, agentService as any, settings as any);
    const { reply, raw, writes } = fakeReply();

    await controller.streamResponse(chatId, messageId, 'user-1', reply);

    expect(raw.writeHead).toHaveBeenCalledWith(
      200,
      expect.objectContaining({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' }),
    );
    const events = writes.filter((w) => w.startsWith('data: ')).map((w) => JSON.parse(w.slice(6)));
    expect(events.map((e) => e.type)).toEqual(['step_result', 'message_chunk', 'message_chunk', 'text', 'message_complete']);
    expect(writes.every((w) => w.endsWith('\n\n'))).toBe(true);
    expect(raw.end).toHaveBeenCalled();
  });
});
