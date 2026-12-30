/**
 * DataAgentService and the Deep research mode (DA4.15, #348): always
 * accepted (#540), the mode on the pending message, the claim of a research
 * message, the features read by the chat,
 * the answer-now audit and the shared research view.
 */
import { openAccess } from '../../test/helpers/open-access';
import { AccessService } from '../access/access.service';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { DataAgentService, shareResearch } from './data-agent.service';
import { PrismaService } from '../prisma/prisma.service';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { createMockPrismaService, MockPrismaService } from '../../test/mocks/prisma.mock';
import { ModelChoiceService } from '../llm/model-choice.service';
import { fixedModelChoice } from '../../test/helpers/model-choice';

describe('DataAgentService — Deep research (DA4.15)', () => {
  let service: DataAgentService;
  let prisma: MockPrismaService;
  let settings: { getSettings: jest.Mock };

  const chat = { id: 'chat-1', ontologyId: 'ont-1', ownerId: 'user-1' };
  const ontology = { id: 'ont-1', status: 'ready', dataAgentEnabled: true };

  async function build(withSettings = true) {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DataAgentService,
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        { provide: AccessService, useValue: openAccess(prisma) },
        { provide: ModelChoiceService, useValue: fixedModelChoice() },
        ...(withSettings ? [{ provide: SystemSettingsService, useValue: settings }] : []),
      ],
    }).compile();
    service = module.get(DataAgentService);
  }

  beforeEach(async () => {
    prisma = createMockPrismaService();
    settings = { getSettings: jest.fn().mockResolvedValue({}) }; // default settings
    prisma.dataChat.findFirst.mockResolvedValue(chat as any);
    prisma.ontology.findUnique.mockResolvedValue(ontology as any);
    prisma.$transaction.mockResolvedValue([{ id: 'u' }, { id: 'a' }, chat] as any);
    prisma.dataChat.update.mockResolvedValue(chat as any);
    await build();
  });

  afterEach(() => jest.clearAllMocks());

  describe('createMessagePair', () => {
    it('stores the mode on the pending assistant message of a deep_research request', async () => {
      await service.createMessagePair('chat-1', 'Why?', { id: 'user-1', roles: ['viewer'] }, { mode: 'deep_research' });
      const assistant = prisma.dataChatMessage.create.mock.calls.find((c: any[]) => c[0].data.role === 'assistant')![0];
      expect(assistant.data.metadata).toEqual({ mode: 'deep_research' });
    });

    it('keeps the Standard pending message at {} (byte-identical)', async () => {
      await service.createMessagePair('chat-1', 'Why?', { id: 'user-1', roles: ['viewer'] }, { mode: 'standard' });
      await service.createMessagePair('chat-1', 'Why?', { id: 'user-1', roles: ['viewer'] });
      const assistants = prisma.dataChatMessage.create.mock.calls.filter((c: any[]) => c[0].data.role === 'assistant');
      expect(assistants.map((c: any[]) => c[0].data.metadata)).toEqual([{}, {}]);
      expect(settings.getSettings).not.toHaveBeenCalled();
    });

    it.each([
      ['default settings', {}],
      ['a stored research.enabled: false (#540)', { dataAgent: { research: { enabled: false } } }],
    ])('accepts deep_research with %s', async (_name, stored) => {
      settings.getSettings.mockResolvedValue(stored);
      await expect(service.createMessagePair('chat-1', 'Why?', { id: 'user-1', roles: ['viewer'] }, { mode: 'deep_research' })).resolves.toEqual({
        userMessage: { id: 'u' },
        assistantMessage: { id: 'a' },
      });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      const assistant = prisma.dataChatMessage.create.mock.calls.find((c: any[]) => c[0].data.role === 'assistant')![0];
      expect(assistant.data.metadata).toEqual({ mode: 'deep_research' });
    });

    it('accepts deep_research without a settings service', async () => {
      await build(false);
      await expect(service.createMessagePair('chat-1', 'Why?', { id: 'user-1', roles: ['viewer'] }, { mode: 'deep_research' })).resolves.toBeDefined();
    });

    it('passes allowDisabled through to the availability check alongside the mode (benchmarks)', async () => {
      prisma.ontology.findUnique.mockResolvedValue({ ...ontology, dataAgentEnabled: false } as any);
      await expect(
        service.createMessagePair('chat-1', 'Why?', { id: 'user-1', roles: ['viewer'] }, { allowDisabled: true, mode: 'deep_research' }),
      ).resolves.toBeDefined();
    });
  });

  describe('claimMessage', () => {
    it('claims a research message, keeping its mode', async () => {
      prisma.dataChatMessage.updateMany.mockResolvedValueOnce({ count: 0 } as any).mockResolvedValueOnce({ count: 1 } as any);
      await expect(service.claimMessage('m-1')).resolves.toBe(true);
      expect(prisma.dataChatMessage.updateMany).toHaveBeenLastCalledWith({
        where: { id: 'm-1', status: 'generating', metadata: { equals: { mode: 'deep_research' } } },
        data: { metadata: { claimed: true, mode: 'deep_research' }, heartbeatAt: expect.any(Date) },
      });
    });

    it('does not claim twice', async () => {
      prisma.dataChatMessage.updateMany.mockResolvedValue({ count: 0 } as any);
      await expect(service.claimMessage('m-1')).resolves.toBe(false);
    });
  });

  describe('getMessageMode', () => {
    it('reads deep_research from the pending message, standard otherwise', async () => {
      prisma.dataChatMessage.findFirst.mockResolvedValueOnce({ metadata: { claimed: true, mode: 'deep_research' } } as any);
      await expect(service.getMessageMode('chat-1', 'm-1')).resolves.toBe('deep_research');
      prisma.dataChatMessage.findFirst.mockResolvedValueOnce({ metadata: { claimed: true } } as any);
      await expect(service.getMessageMode('chat-1', 'm-1')).resolves.toBe('standard');
      prisma.dataChatMessage.findFirst.mockResolvedValueOnce(null);
      await expect(service.getMessageMode('chat-1', 'm-1')).resolves.toBe('standard');
    });
  });

  describe('getFeatures', () => {
    it('reports the web search, suggestions, diagnostics and feedback switches, and no research switch (#540)', async () => {
      settings.getSettings.mockResolvedValue({ dataAgent: { research: { enabled: false } }, features: { webSearchEnabled: true } });
      await expect(service.getFeatures({})).resolves.toEqual({
        webSearch: { enabled: true },
        suggestions: { enabled: true },
        diagnostics: { enabled: true },
        feedback: { enabled: true },
        usage: { enabled: true },
        publicLinks: { enabled: false },
      });
    });

    it('reports public links on only with the switch and the permission (ACC.8, #1382)', async () => {
      const may = { permissions: ['data_agent:share'] };
      const publicLinks = async (enabled: boolean | undefined, person: { permissions?: string[] }) => {
        settings.getSettings.mockResolvedValueOnce(enabled === undefined ? {} : { access: { publicChatLinks: { enabled } } });
        return (await service.getFeatures(person)).publicLinks.enabled;
      };
      expect(await publicLinks(true, may)).toBe(true);
      expect(await publicLinks(true, { permissions: ['data_agent:write'] })).toBe(false);
      expect(await publicLinks(false, may)).toBe(false);
      expect(await publicLinks(undefined, may)).toBe(false);
      settings.getSettings.mockRejectedValueOnce(new Error('down'));
      expect((await service.getFeatures(may)).publicLinks.enabled).toBe(false);
    });

    it('reports usage on only with both switches on (QU.3, #1054)', async () => {
      for (const [diagnostics, usage] of [[true, false], [false, true], [false, false]]) {
        settings.getSettings.mockResolvedValueOnce({ dataAgent: { diagnostics: { enabled: diagnostics }, usage: { enabled: usage } } });
        expect((await service.getFeatures({})).usage).toEqual({ enabled: false });
      }
      settings.getSettings.mockRejectedValueOnce(new Error('down'));
      expect((await service.getFeatures({})).usage).toEqual({ enabled: true });
    });

    it('reports feedback off when the setting is off, on when the settings cannot be read (ANS.4, #975)', async () => {
      settings.getSettings.mockResolvedValueOnce({ dataAgent: { feedback: { enabled: false } } });
      expect((await service.getFeatures({})).feedback).toEqual({ enabled: false });
      settings.getSettings.mockRejectedValueOnce(new Error('down'));
      expect((await service.getFeatures({})).feedback).toEqual({ enabled: true });
    });

    it('reports diagnostics off when the setting is off (DIAG.3, #517)', async () => {
      settings.getSettings.mockResolvedValue({ dataAgent: { diagnostics: { enabled: false } } });
      expect((await service.getFeatures({})).diagnostics).toEqual({ enabled: false });
    });

    it('reports diagnostics on by default, also when the settings cannot be read', async () => {
      settings.getSettings.mockResolvedValueOnce({});
      expect((await service.getFeatures({})).diagnostics).toEqual({ enabled: true });
      settings.getSettings.mockRejectedValueOnce(new Error('down'));
      expect((await service.getFeatures({})).diagnostics).toEqual({ enabled: true });
    });
  });

  describe('auditAnswerNow', () => {
    it('writes data_agent.answer_now with ids and the outcome only', async () => {
      await service.auditAnswerNow('user-1', 'chat-1', 'm-1', 'stopping');
      expect(prisma.auditEvent.create).toHaveBeenCalledWith({
        data: {
          actorUserId: 'user-1',
          action: 'data_agent.answer_now',
          targetType: 'data_chat_message',
          targetId: 'm-1',
          meta: { chatId: 'chat-1', messageId: 'm-1', outcome: 'stopping' },
        },
      });
    });

    it('never fails the request when the audit write fails', async () => {
      prisma.auditEvent.create.mockRejectedValueOnce(new Error('db'));
      await expect(service.auditAnswerNow('user-1', 'chat-1', 'm-1', 'not_running')).resolves.toBeUndefined();
    });
  });
});

describe('shareResearch (DA4.15): the research of a shared message', () => {
  it('keeps the brief and report text and drops ids, limits, budget and reflections', () => {
    const shared = shareResearch({
      brief: {
        interpretation: 'Revenue by region',
        concepts: [{ name: 'Revenue', displayName: 'Revenue', role: 'measure', status: 'full', definition: 'Money in', source: 'business_model' }],
        subQuestions: [{ id: 'sq1', text: 'Revenue by region', purpose: 'answer', dependsOn: [], concepts: ['Revenue'] }],
        noData: [],
        toolCalls: 3,
      },
      report: {
        answer: 'EU leads.',
        findings: [{ id: 'f1', subQuestionId: 'sq1', statement: 'EU leads', status: 'confirmed', primary: true, columns: ['r'], rowCount: 2, truncated: false }],
        unanswered: [{ what: 'Margin', reason: 'no data' }],
        assumptions: ['Calendar year'],
        stoppedBy: null,
        totals: { costUsd: 0.4 },
        writer: 'model',
        outsideContext: null,
      },
      reflections: [{ decision: 'stop' }],
      limits: { maxQueries: 20 },
      budget: { costUsd: 0.4 },
      located: [{ subQuestionId: 'sq1' }],
    }) as any;

    expect(Object.keys(shared).sort()).toEqual(['brief', 'report']);
    expect(shared.brief.subQuestions).toEqual([{ text: 'Revenue by region', purpose: 'answer' }]);
    expect(shared.brief).not.toHaveProperty('toolCalls');
    expect(shared.report.findings[0]).not.toHaveProperty('id');
    expect(shared.report.findings[0]).not.toHaveProperty('subQuestionId');
    expect(shared.report).not.toHaveProperty('totals');
    expect(shared.report.unanswered).toEqual([{ what: 'Margin', reason: 'no data' }]);
  });

  it('is null for a message without research', () => {
    expect(shareResearch(undefined)).toBeNull();
    expect(shareResearch({})).toBeNull();
  });
});
