/**
 * The SSE route for Data Agent answers (DA2.10): unbuffered, and every agent
 * event (including message_chunk and step_result) is written as it happens.
 */
import { setAiBudgetGate } from '../ai-usage/ai-usage-context';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { capReached } from '../../test/helpers/budget-gate';
import { Logger, NotFoundException } from '@nestjs/common';
import { ProviderNotAvailableException } from '../llm/provider-ref';
import { SETUP_FAILURE_MESSAGE } from './answer-end';
import { ChatDeletedError } from './chat-deleted';
import { OntologyNotAvailableException } from './ontology-availability';
import { AgentStreamController } from './agent-stream.controller';
import { testAnswerModel, testRegisteredModel } from '../../test/helpers/answer-model';
import { ENVIRONMENT_CHOICE } from '../../test/helpers/model-choice';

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

const USER = { id: 'user-1', roles: ['viewer'] } as unknown as RequestUser;

describe('AgentStreamController', () => {
  const chatId = '00000000-0000-0000-0000-000000000001';
  const messageId = '00000000-0000-0000-0000-000000000002';

  it('disables proxy buffering and forwards streamed events in order', async () => {
    const dataAgentService = {
      findChatById: jest.fn().mockResolvedValue({ id: chatId, ontologyId: 'ont-1', llmProvider: null }),
      modelForAnswer: jest.fn().mockResolvedValue(ENVIRONMENT_CHOICE),
      assertOntologyAvailableForAgent: jest.fn().mockResolvedValue({ id: 'ont-1' }),
      claimMessage: jest.fn().mockResolvedValue(true),
      getLastUserMessage: jest.fn().mockResolvedValue({ content: 'Revenue by month?' }),
      getMessageMode: jest.fn().mockResolvedValue('standard'),
    };
    const agentService = {
      resolveAnswerModel: jest.fn().mockResolvedValue(testAnswerModel()),
      executeAgent: jest.fn(async (_c, _m, _q, _u, emit: (e: object) => void) => {
        emit({ type: 'step_result', stepId: 1, columns: ['m'], rows: [['Jan']], rowCount: 1, truncated: false });
        emit({ type: 'message_chunk', content: 'Hel' });
        emit({ type: 'message_chunk', content: 'lo' });
        emit({ type: 'text', content: 'Hello' });
        emit({ type: 'message_complete', content: 'Hello', metadata: {} });
      }),
    };
    const settings = { getSettings: jest.fn().mockResolvedValue({ features: {}, agentConfigs: {} }) };
    const controller = new AgentStreamController(dataAgentService as any, agentService as any, settings as any, {} as any);
    const { reply, raw, writes } = fakeReply();

    await controller.streamResponse(chatId, messageId, USER, reply);

    expect(raw.writeHead).toHaveBeenCalledWith(
      200,
      expect.objectContaining({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' }),
    );
    const events = writes.filter((w) => w.startsWith('data: ')).map((w) => JSON.parse(w.slice(6)));
    expect(events.map((e) => e.type)).toEqual(['step_result', 'message_chunk', 'message_chunk', 'text', 'message_complete']);
    expect(writes.every((w) => w.endsWith('\n\n'))).toBe(true);
    expect(raw.end).toHaveBeenCalled();
    // DA4.15: a standard message runs with the same arguments as before (no options)
    expect(agentService.executeAgent.mock.calls[0]).toHaveLength(7);
  });

  it('runs a deep_research message with the mode option (DA4.15)', async () => {
    const dataAgentService = {
      findChatById: jest.fn().mockResolvedValue({ id: chatId, ontologyId: 'ont-1', llmProvider: null }),
      modelForAnswer: jest.fn().mockResolvedValue(ENVIRONMENT_CHOICE),
      assertOntologyAvailableForAgent: jest.fn().mockResolvedValue({ id: 'ont-1' }),
      claimMessage: jest.fn().mockResolvedValue(true),
      getLastUserMessage: jest.fn().mockResolvedValue({ content: 'Why did revenue fall?' }),
      getMessageMode: jest.fn().mockResolvedValue('deep_research'),
    };
    const agentService = {
      resolveAnswerModel: jest.fn().mockResolvedValue(testAnswerModel()),
      executeAgent: jest.fn(async (_c, _m, _q, _u, emit: (e: object) => void) => {
        emit({ type: 'research_brief', brief: {} });
        emit({ type: 'report', report: {} });
        emit({ type: 'message_complete', content: 'x', metadata: {} });
      }),
    };
    const settings = { getSettings: jest.fn().mockResolvedValue({ features: {}, agentConfigs: {} }) };
    const controller = new AgentStreamController(dataAgentService as any, agentService as any, settings as any, {} as any);
    const { reply, writes } = fakeReply();

    await controller.streamResponse(chatId, messageId, USER, reply);

    const call = agentService.executeAgent.mock.calls[0] as unknown[];
    expect(call[call.length - 1]).toEqual({ mode: 'deep_research' });
    const events = writes.filter((w) => w.startsWith('data: ')).map((w) => JSON.parse(w.slice(6)));
    expect(events.map((e) => e.type)).toEqual(['research_brief', 'report', 'message_complete']);
  });

  describe('an agent that rejects', () => {
    async function run(error: Error) {
      const dataAgentService = {
        findChatById: jest.fn().mockResolvedValue({ id: chatId, ontologyId: 'ont-1', llmProvider: null }),
      modelForAnswer: jest.fn().mockResolvedValue(ENVIRONMENT_CHOICE),
        assertOntologyAvailableForAgent: jest.fn().mockResolvedValue({ id: 'ont-1' }),
        claimMessage: jest.fn().mockResolvedValue(true),
        getLastUserMessage: jest.fn().mockResolvedValue({ content: 'Revenue by month?' }),
        getMessageMode: jest.fn().mockResolvedValue('standard'),
        failAnswer: jest.fn().mockResolvedValue(undefined),
      };
      const agentService = { resolveAnswerModel: jest.fn().mockResolvedValue(testAnswerModel()), executeAgent: jest.fn().mockRejectedValue(error) };
      const settings = { getSettings: jest.fn().mockResolvedValue({ features: {}, agentConfigs: {} }) };
      const logged = jest.spyOn(Logger.prototype, 'log').mockImplementation();
      const errors = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      const controller = new AgentStreamController(dataAgentService as any, agentService as any, settings as any, {} as any);
      const { reply, raw, writes } = fakeReply();
      await controller.streamResponse(chatId, messageId, USER, reply);
      const calls = { log: logged.mock.calls.slice(), error: errors.mock.calls.slice() };
      logged.mockRestore();
      errors.mockRestore();
      const events = writes.filter((w) => w.startsWith('data: ')).map((w) => JSON.parse(w.slice(6)));
      return { events, raw, calls };
    }

    it('sends one chat_deleted error for a deleted chat and logs ids only, not as an error (#747)', async () => {
      const { events, raw, calls } = await run(new ChatDeletedError());
      expect(events).toEqual([{ type: 'message_error', message: new ChatDeletedError().message, code: 'chat_deleted' }]);
      expect(raw.end).toHaveBeenCalledTimes(1);
      expect(calls.error).toEqual([]);
      expect(calls.log).toEqual([[`Answer ${messageId} of chat ${chatId} ended: the chat was deleted`]]);
    });

    it('sends any other error without a code and logs it as an error', async () => {
      const { events, calls } = await run(new Error('boom'));
      expect(events).toEqual([{ type: 'message_error', message: 'boom' }]);
      expect(calls.error).toHaveLength(1);
    });
  });

  describe('the model of the run (#1388)', () => {
    const model = testRegisteredModel();
    const dataAgent = { openai: { reasoningLevel: 'high' } };

    const choice = { model: { id: 'm1', name: 'Fast' }, ref: null };

    async function run(stored: object, mode = 'standard') {
      const dataAgentService = {
        findChatById: jest.fn().mockResolvedValue({ id: chatId, ontologyId: 'ont-1', llmProvider: 'anthropic' }),
        modelForAnswer: jest.fn().mockResolvedValue(stored),
        assertOntologyAvailableForAgent: jest.fn().mockResolvedValue({ id: 'ont-1' }),
        claimMessage: jest.fn().mockResolvedValue(true),
        getLastUserMessage: jest.fn().mockResolvedValue({ content: 'Revenue by month?' }),
        getMessageMode: jest.fn().mockResolvedValue(mode),
        failAnswer: jest.fn().mockResolvedValue(undefined),
      };
      const agentService = {
        executeAgent: jest.fn().mockResolvedValue(undefined),
        resolveAnswerModel: jest.fn().mockResolvedValue(model),
      };
      const settings = { getSettings: jest.fn().mockResolvedValue({ features: {}, agentConfigs: { dataAgent } }) };
      const controller = new AgentStreamController(dataAgentService as any, agentService as any, settings as any, {} as any);
      await controller.streamResponse(chatId, messageId, USER, fakeReply().reply);
      expect(dataAgentService.failAnswer).not.toHaveBeenCalled();
      expect(agentService.executeAgent).toHaveBeenCalledTimes(1);
      return { args: agentService.executeAgent.mock.calls[0] as unknown[], agentService, dataAgentService };
    }

    it('is the one stored with the message, checked again for the person who asks (#1393), with the Agent configuration', async () => {
      const { args, agentService, dataAgentService } = await run(choice);
      expect(dataAgentService.modelForAnswer.mock.calls).toEqual([[USER, messageId]]);
      expect(agentService.resolveAnswerModel.mock.calls).toEqual([[choice, dataAgent]]);
      expect(args[5]).toBe(model);
    });

    it('a Deep research message runs on the same one', async () => {
      const { args } = await run(choice, 'deep_research');
      expect(args[5]).toBe(model);
      expect(args[7]).toEqual({ mode: 'deep_research' });
    });
  });

  describe('the daily token cap (#991)', () => {
    afterEach(() => setAiBudgetGate(null));

    function setup(claimed = true) {
      const dataAgentService = {
        findChatById: jest.fn().mockResolvedValue({ id: chatId, ontologyId: 'ont-1', llmProvider: null }),
      modelForAnswer: jest.fn().mockResolvedValue(ENVIRONMENT_CHOICE),
        assertOntologyAvailableForAgent: jest.fn().mockResolvedValue({ id: 'ont-1' }),
        claimMessage: jest.fn().mockResolvedValue(claimed),
        getLastUserMessage: jest.fn().mockResolvedValue({ content: 'Revenue by month?' }),
        getMessageMode: jest.fn().mockResolvedValue('standard'),
        failAnswer: jest.fn().mockResolvedValue(undefined),
      };
      const agentService = { resolveAnswerModel: jest.fn().mockResolvedValue(testAnswerModel()), executeAgent: jest.fn().mockResolvedValue(undefined) };
      const settings = { getSettings: jest.fn().mockResolvedValue({ features: {}, agentConfigs: {} }) };
      const controller = new AgentStreamController(dataAgentService as any, agentService as any, settings as any, {} as any);
      const reply = fakeReply();
      return { dataAgentService, agentService, ...reply, stream: () => controller.streamResponse(chatId, messageId, USER, reply.reply) };
    }

    it('refuses before the stream opens and ends the answer as budget_exceeded', async () => {
      const gate = capReached();
      const t = setup();
      await expect(t.stream()).rejects.toMatchObject({ status: 429, response: { code: 'TOKEN_BUDGET_EXCEEDED' } });
      expect(gate.mock.calls).toEqual([['user-1']]);
      expect(t.dataAgentService.failAnswer.mock.calls).toEqual([[messageId, 'budget_exceeded']]);
      expect(t.reply.hijack).not.toHaveBeenCalled();
      expect(t.raw.writeHead).not.toHaveBeenCalled();
      expect(t.agentService.executeAgent).not.toHaveBeenCalled();
    });

    it('checks once: an answer that started is not checked again', async () => {
      const gate = capReached(1);
      const t = setup();
      await t.stream();
      expect(t.agentService.executeAgent).toHaveBeenCalledTimes(1);
      expect(gate).toHaveBeenCalledTimes(1);
    });

    it('an answer already taken stays 409 and is not ended', async () => {
      capReached();
      const t = setup(false);
      await expect(t.stream()).rejects.toMatchObject({ status: 409 });
      expect(t.dataAgentService.failAnswer).not.toHaveBeenCalled();
    });

    it('a check that cannot run ends the answer as setup_failed', async () => {
      setAiBudgetGate(async () => Promise.reject(new Error('no database')));
      const t = setup();
      await expect(t.stream()).rejects.toThrow('no database');
      expect(t.dataAgentService.failAnswer.mock.calls).toEqual([[messageId, 'setup_failed']]);
    });
  });

  describe('answer-now (DA4.15)', () => {
    function setup(outcome: 'stopping' | 'not_running' | 'already_stopping', chatFound = true) {
      const dataAgentService = {
        findChatById: chatFound
          ? jest.fn().mockResolvedValue({ id: chatId })
          : jest.fn().mockRejectedValue(new (require('@nestjs/common').NotFoundException)()),
        auditAnswerNow: jest.fn().mockResolvedValue(undefined),
      };
      const liveAnswers = { requestAnswerNow: jest.fn().mockResolvedValue(outcome) };
      const controller = new AgentStreamController(dataAgentService as any, {} as any, {} as any, liveAnswers as any);
      return { controller, dataAgentService, liveAnswers };
    }

    it('answers 202 stopping for a running research run and audits ids only', async () => {
      const { controller, dataAgentService, liveAnswers } = setup('stopping');
      await expect(controller.answerNow(chatId, messageId, 'user-1')).resolves.toEqual({ messageId, status: 'stopping' });
      expect(liveAnswers.requestAnswerNow).toHaveBeenCalledWith(messageId, chatId);
      expect(dataAgentService.auditAnswerNow).toHaveBeenCalledWith('user-1', chatId, messageId, 'stopping');
    });

    it('answers 202 again while the run is already stopping', async () => {
      const { controller } = setup('already_stopping');
      await expect(controller.answerNow(chatId, messageId, 'user-1')).resolves.toEqual({ messageId, status: 'stopping' });
    });

    it('answers 409 RESEARCH_NOT_RUNNING for a standard or finished message', async () => {
      const { controller, dataAgentService } = setup('not_running');
      await expect(controller.answerNow(chatId, messageId, 'user-1')).rejects.toMatchObject({
        status: 409,
        response: { code: 'RESEARCH_NOT_RUNNING' },
      });
      expect(dataAgentService.auditAnswerNow).toHaveBeenCalledWith('user-1', chatId, messageId, 'not_running');
    });

    it('answers 404 for a chat the user does not own', async () => {
      const { controller, liveAnswers } = setup('stopping', false);
      await expect(controller.answerNow(chatId, messageId, 'user-1')).rejects.toMatchObject({ status: 404 });
      expect(liveAnswers.requestAnswerNow).not.toHaveBeenCalled();
    });
  });

  it('refuses a switched-off ontology before the stream opens', async () => {
    const dataAgentService = {
      findChatById: jest.fn().mockResolvedValue({ id: chatId, ontologyId: 'ont-1', llmProvider: null }),
      modelForAnswer: jest.fn().mockResolvedValue(ENVIRONMENT_CHOICE),
      assertOntologyAvailableForAgent: jest
        .fn()
        .mockRejectedValue(new OntologyNotAvailableException()),
      claimMessage: jest.fn().mockResolvedValue(true),
      failAnswer: jest.fn().mockResolvedValue(undefined),
      getLastUserMessage: jest.fn(),
    };
    const agentService = { executeAgent: jest.fn() };
    const settings = { getSettings: jest.fn() };
    const controller = new AgentStreamController(dataAgentService as any, agentService as any, settings as any, {} as any);
    const { reply, raw } = fakeReply();

    await expect(controller.streamResponse(chatId, messageId, USER, reply)).rejects.toBeInstanceOf(
      OntologyNotAvailableException,
    );
    expect(dataAgentService.assertOntologyAvailableForAgent).toHaveBeenCalledWith(USER, 'ont-1', { ownChat: true });
    expect(reply.hijack).not.toHaveBeenCalled();
    expect(raw.writeHead).not.toHaveBeenCalled();
    // #817: claimed only to end it, so it does not stay `generating`
    expect(dataAgentService.failAnswer).toHaveBeenCalledWith(messageId, 'setup_failed');
    expect(agentService.executeAgent).not.toHaveBeenCalled();
  });

  describe('every exit ends the message (#817)', () => {
    function setup(over: Record<string, unknown> = {}) {
      const dataAgentService = {
        findChatById: jest.fn().mockResolvedValue({ id: chatId, ontologyId: 'ont-1', llmProvider: null }),
      modelForAnswer: jest.fn().mockResolvedValue(ENVIRONMENT_CHOICE),
        assertOntologyAvailableForAgent: jest.fn().mockResolvedValue({ id: 'ont-1' }),
        claimMessage: jest.fn().mockResolvedValue(true),
        getLastUserMessage: jest.fn().mockResolvedValue({ content: 'Revenue by month?' }),
        getMessageMode: jest.fn().mockResolvedValue('standard'),
        failAnswer: jest.fn().mockResolvedValue(undefined),
        ...over,
      };
      const agentService = { executeAgent: jest.fn() };
      const settings = { getSettings: jest.fn().mockResolvedValue({ features: {}, agentConfigs: {} }) };
      const controller = new AgentStreamController(dataAgentService as any, agentService as any, settings as any, {} as any);
      return { controller, dataAgentService, agentService, settings, ...fakeReply() };
    }
    let errors: jest.SpyInstance;
    beforeEach(() => (errors = jest.spyOn(Logger.prototype, 'error').mockImplementation()));
    afterEach(() => errors.mockRestore());

    it('no question in the chat: no_user_message', async () => {
      const t = setup({ getLastUserMessage: jest.fn().mockResolvedValue(null) });
      await t.controller.streamResponse(chatId, messageId, USER, t.reply);
      expect(t.dataAgentService.failAnswer).toHaveBeenCalledWith(messageId, 'no_user_message');
      expect(t.writes.join('')).toContain('message_error');
      expect(t.agentService.executeAgent).not.toHaveBeenCalled();
      expect(t.raw.end).toHaveBeenCalledTimes(1);
    });

    it('the settings cannot be read: setup_failed', async () => {
      const t = setup();
      t.settings.getSettings.mockRejectedValue(new Error('down'));
      await t.controller.streamResponse(chatId, messageId, USER, t.reply);
      expect(t.dataAgentService.failAnswer).toHaveBeenCalledWith(messageId, 'setup_failed');
      expect(t.writes.join('')).toContain('message_error');
    });

    it('a provider that is off or has no model that is on: provider_not_available, in plain words (#1390)', async () => {
      const t = setup();
      Object.assign(t.agentService, { resolveAnswerModel: jest.fn().mockRejectedValue(new ProviderNotAvailableException()) });
      await t.controller.streamResponse(chatId, messageId, USER, t.reply);
      expect(t.dataAgentService.failAnswer.mock.calls).toEqual([[messageId, 'provider_not_available']]);
      const { provider_not_available: message } = SETUP_FAILURE_MESSAGE;
      expect(t.writes.join('')).toContain(JSON.stringify({ type: 'message_error', message, code: 'provider_not_available' }));
      expect(t.agentService.executeAgent).not.toHaveBeenCalled();
      expect(t.raw.end).toHaveBeenCalledTimes(1);
    });

    it('a claimed message or one of another chat: 409 ANSWER_IN_PROGRESS before the stream opens, and left as it is', async () => {
      const t = setup({ claimMessage: jest.fn().mockResolvedValue(false) });
      await expect(t.controller.streamResponse(chatId, messageId, USER, t.reply)).rejects.toMatchObject({
        status: 409,
        response: { code: 'ANSWER_IN_PROGRESS' },
      });
      expect(t.dataAgentService.claimMessage).toHaveBeenCalledWith(messageId, chatId);
      expect(t.reply.hijack).not.toHaveBeenCalled();
      expect(t.raw.writeHead).not.toHaveBeenCalled();
      expect(t.dataAgentService.failAnswer).not.toHaveBeenCalled();
    });

    it('an unknown chat is 404 before the stream opens, and claims nothing', async () => {
      const t = setup({ findChatById: jest.fn().mockRejectedValue(new NotFoundException()) });
      await expect(t.controller.streamResponse(chatId, messageId, USER, t.reply)).rejects.toMatchObject({ status: 404 });
      expect(t.dataAgentService.claimMessage).not.toHaveBeenCalled();
      expect(t.raw.writeHead).not.toHaveBeenCalled();
    });

    it('a switched-off ontology leaves a message another request answers alone', async () => {
      const t = setup({
        assertOntologyAvailableForAgent: jest.fn().mockRejectedValue(new OntologyNotAvailableException()),
        claimMessage: jest.fn().mockResolvedValue(false),
      });
      await expect(t.controller.streamResponse(chatId, messageId, USER, t.reply)).rejects.toBeInstanceOf(
        OntologyNotAvailableException,
      );
      expect(t.dataAgentService.claimMessage).toHaveBeenCalledWith(messageId, chatId);
      expect(t.dataAgentService.failAnswer).not.toHaveBeenCalled();
    });
  });
});
