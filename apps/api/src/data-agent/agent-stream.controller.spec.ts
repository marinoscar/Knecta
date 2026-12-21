/**
 * The SSE route for Data Agent answers (DA2.10): unbuffered, and every agent
 * event (including message_chunk and step_result) is written as it happens.
 */
import { OntologyNotAvailableException } from './ontology-availability';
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
      findChatById: jest.fn().mockResolvedValue({ id: chatId, ontologyId: 'ont-1', llmProvider: null }),
      assertOntologyAvailableForAgent: jest.fn().mockResolvedValue({ id: 'ont-1' }),
      claimMessage: jest.fn().mockResolvedValue(true),
      getLastUserMessage: jest.fn().mockResolvedValue({ content: 'Revenue by month?' }),
      getMessageMode: jest.fn().mockResolvedValue('standard'),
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
    // DA4.15: a standard message runs with the same arguments as before (no options)
    expect(agentService.executeAgent.mock.calls[0]).toHaveLength(8);
  });

  it('runs a deep_research message with the mode option (DA4.15)', async () => {
    const dataAgentService = {
      findChatById: jest.fn().mockResolvedValue({ id: chatId, ontologyId: 'ont-1', llmProvider: null }),
      assertOntologyAvailableForAgent: jest.fn().mockResolvedValue({ id: 'ont-1' }),
      claimMessage: jest.fn().mockResolvedValue(true),
      getLastUserMessage: jest.fn().mockResolvedValue({ content: 'Why did revenue fall?' }),
      getMessageMode: jest.fn().mockResolvedValue('deep_research'),
    };
    const agentService = {
      executeAgent: jest.fn(async (_c, _m, _q, _u, emit: (e: object) => void) => {
        emit({ type: 'research_brief', brief: {} });
        emit({ type: 'report', report: {} });
        emit({ type: 'message_complete', content: 'x', metadata: {} });
      }),
    };
    const settings = { getSettings: jest.fn().mockResolvedValue({ features: {}, agentConfigs: {} }) };
    const controller = new AgentStreamController(dataAgentService as any, agentService as any, settings as any);
    const { reply, writes } = fakeReply();

    await controller.streamResponse(chatId, messageId, 'user-1', reply);

    const call = agentService.executeAgent.mock.calls[0] as unknown[];
    expect(call[call.length - 1]).toEqual({ mode: 'deep_research' });
    const events = writes.filter((w) => w.startsWith('data: ')).map((w) => JSON.parse(w.slice(6)));
    expect(events.map((e) => e.type)).toEqual(['research_brief', 'report', 'message_complete']);
  });

  describe('answer-now (DA4.15)', () => {
    function setup(outcome: 'stopping' | 'not_running' | 'already_stopping', chatFound = true) {
      const dataAgentService = {
        findChatById: chatFound
          ? jest.fn().mockResolvedValue({ id: chatId })
          : jest.fn().mockRejectedValue(new (require('@nestjs/common').NotFoundException)()),
        auditAnswerNow: jest.fn().mockResolvedValue(undefined),
      };
      const agentService = { researchRuns: { answerNow: jest.fn().mockReturnValue(outcome) } };
      const controller = new AgentStreamController(dataAgentService as any, agentService as any, {} as any);
      return { controller, dataAgentService, agentService };
    }

    it('answers 202 stopping for a running research run and audits ids only', async () => {
      const { controller, dataAgentService, agentService } = setup('stopping');
      await expect(controller.answerNow(chatId, messageId, 'user-1')).resolves.toEqual({ messageId, status: 'stopping' });
      expect(agentService.researchRuns.answerNow).toHaveBeenCalledWith(messageId, chatId, 'user-1');
      expect(dataAgentService.auditAnswerNow).toHaveBeenCalledWith('user-1', chatId, messageId, 'stopping');
    });

    it('answers 202 again while the run is already stopping', async () => {
      const { controller } = setup('already_stopping');
      await expect(controller.answerNow(chatId, messageId, 'user-1')).resolves.toEqual({ messageId, status: 'stopping' });
    });

    it('answers 409 RESEARCH_NOT_RUNNING for a standard or finished message', async () => {
      const { controller } = setup('not_running');
      await expect(controller.answerNow(chatId, messageId, 'user-1')).rejects.toMatchObject({
        status: 409,
        response: { code: 'RESEARCH_NOT_RUNNING' },
      });
    });

    it('answers 404 for a chat the user does not own', async () => {
      const { controller, agentService } = setup('stopping', false);
      await expect(controller.answerNow(chatId, messageId, 'user-1')).rejects.toMatchObject({ status: 404 });
      expect(agentService.researchRuns.answerNow).not.toHaveBeenCalled();
    });
  });

  it('refuses a switched-off ontology before the stream opens', async () => {
    const dataAgentService = {
      findChatById: jest.fn().mockResolvedValue({ id: chatId, ontologyId: 'ont-1', llmProvider: null }),
      assertOntologyAvailableForAgent: jest
        .fn()
        .mockRejectedValue(new OntologyNotAvailableException()),
      claimMessage: jest.fn(),
      getLastUserMessage: jest.fn(),
    };
    const agentService = { executeAgent: jest.fn() };
    const settings = { getSettings: jest.fn() };
    const controller = new AgentStreamController(dataAgentService as any, agentService as any, settings as any);
    const { reply, raw } = fakeReply();

    await expect(controller.streamResponse(chatId, messageId, 'user-1', reply)).rejects.toBeInstanceOf(
      OntologyNotAvailableException,
    );
    expect(dataAgentService.assertOntologyAvailableForAgent).toHaveBeenCalledWith('ont-1');
    expect(reply.hijack).not.toHaveBeenCalled();
    expect(raw.writeHead).not.toHaveBeenCalled();
    expect(dataAgentService.claimMessage).not.toHaveBeenCalled();
    expect(agentService.executeAgent).not.toHaveBeenCalled();
  });
});
