import { openAccess } from '../../../test/helpers/open-access';
import { Logger, NotFoundException } from '@nestjs/common';
import { buildBundle } from './build-bundle';
import { DIAGNOSTICS_MARKDOWN_SEPARATOR, DiagnosticsExportService } from './diagnostics-export.service';
import type { DiagnosticBundle } from './bundle.types';

/**
 * DIAG.3 (#517): access to the owner's downloads (switch, ownership, message),
 * the formats and the audit. `DiagnosticsService` is mocked: it checks
 * nothing, so what matters is that it is called only after the checks here.
 */
const person = (id: string) => ({ id, roles: ['viewer'] });

describe('DiagnosticsExportService', () => {
  const CHAT = '11111111-1111-4111-8111-111111111111';
  const MESSAGE = '22222222-2222-4222-8222-222222222222';
  const OWNER = '33333333-3333-4333-8333-333333333333';
  const SECRET = 'planted-question-about-ACME';

  let chats: Array<Record<string, any>>;
  let messages: Array<Record<string, any>>;
  let prisma: any;
  let diagnostics: { getMessageBundle: jest.Mock; getChatBundles: jest.Mock };
  let settings: { getSettings: jest.Mock };
  let service: DiagnosticsExportService;

  const matches = (row: Record<string, any>, where: Record<string, any>) =>
    Object.entries(where).every(([k, v]) => row[k] === v);

  const bundle = (messageId: string, level: 'shareable' | 'full' = 'full'): DiagnosticBundle => {
    const built = buildBundle({
      message: {
        id: messageId,
        chatId: CHAT,
        content: 'an answer',
        metadata: {},
        status: 'complete',
        createdAt: new Date('2026-01-01T00:00:00Z'),
      } as any,
      chat: { id: CHAT, ontologyId: 'onto', ownerId: OWNER, benchmarkId: null } as any,
      question: { id: 'q', content: SECRET, createdAt: new Date('2026-01-01T00:00:00Z') } as any,
      now: new Date('2026-01-02T00:00:00Z'),
    });
    built.header.level = level;
    return built;
  };

  const audits = () => prisma.auditEvent.create.mock.calls.map((c: any) => c[0].data);

  beforeEach(() => {
    chats = [{ id: CHAT, ownerId: OWNER, benchmarkId: null }];
    messages = [
      { id: MESSAGE, chatId: CHAT, role: 'assistant' },
      { id: 'user-message', chatId: CHAT, role: 'user' },
    ];
    prisma = {
      dataChat: { findFirst: jest.fn(async ({ where }: any) => chats.find((c) => matches(c, where)) ?? null) },
      dataChatMessage: { findFirst: jest.fn(async ({ where }: any) => messages.find((m) => matches(m, where)) ?? null) },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    diagnostics = {
      getMessageBundle: jest.fn(async (r: any) => bundle(r.messageId, r.level)),
      getChatBundles: jest.fn(async (r: any) => [bundle('m-1', r.level), bundle('m-2', r.level)]),
    };
    settings = { getSettings: jest.fn().mockResolvedValue({}) };
    service = new DiagnosticsExportService(prisma, diagnostics as any, openAccess(prisma), settings as any);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  const noRead = () => {
    expect(diagnostics.getMessageBundle).not.toHaveBeenCalled();
    expect(diagnostics.getChatBundles).not.toHaveBeenCalled();
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  };

  const both = (userId = OWNER, chatId = CHAT) => [
    () => service.exportMessage(chatId, MESSAGE, person(userId), 'json', 'shareable'),
    () => service.exportChat(chatId, person(userId), 'json', 'shareable'),
  ];

  describe('access', () => {
    it('404 while switched off, before any chat or message is loaded', async () => {
      settings.getSettings.mockResolvedValue({ dataAgent: { diagnostics: { enabled: false } } });
      for (const call of both()) await expect(call()).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.assertEnabled()).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.dataChat.findFirst).not.toHaveBeenCalled();
      expect(prisma.dataChatMessage.findFirst).not.toHaveBeenCalled();
      noRead();
    });

    it('is on by default, without a settings service and when the settings cannot be read', async () => {
      await expect(service.isEnabled()).resolves.toBe(true);
      await expect(new DiagnosticsExportService(prisma, diagnostics as any, openAccess(prisma)).isEnabled()).resolves.toBe(true);
      settings.getSettings.mockRejectedValue(new Error('down'));
      await expect(service.isEnabled()).resolves.toBe(true);
    });

    it("404 for a chat that is not the caller's", async () => {
      for (const call of both('someone-else')) await expect(call()).rejects.toThrow('Chat not found');
      expect(prisma.dataChatMessage.findFirst).not.toHaveBeenCalled();
      noRead();
    });

    it('404 for an unknown chat', async () => {
      for (const call of both(OWNER, 'unknown')) await expect(call()).rejects.toThrow('Chat not found');
      noRead();
    });

    it('404 for a benchmark trial chat, even for its owner', async () => {
      chats[0].benchmarkId = 'bench-1';
      for (const call of both()) await expect(call()).rejects.toThrow('Chat not found');
      noRead();
    });

    it('asks for the chat by id, owner and benchmarkId null', async () => {
      await service.exportChat(CHAT, person(OWNER), 'json', 'shareable');
      expect(prisma.dataChat.findFirst).toHaveBeenCalledWith({
        where: { id: CHAT, ownerId: OWNER, benchmarkId: null },
        select: { id: true },
      });
    });

    it.each([
      ['an unknown message', 'nope'],
      ['a user message', 'user-message'],
    ])('404 for %s', async (_name, id) => {
      await expect(service.exportMessage(CHAT, id, person(OWNER), 'json', 'shareable')).rejects.toThrow('Message not found');
      noRead();
    });

    it('404 for an assistant message of another chat', async () => {
      messages[0].chatId = 'another-chat';
      await expect(service.exportMessage(CHAT, MESSAGE, person(OWNER), 'json', 'shareable')).rejects.toThrow('Message not found');
      noRead();
    });

    it('passes authorisedAs chat_owner only after the ownership check', async () => {
      const order: string[] = [];
      prisma.dataChat.findFirst.mockImplementation(async () => {
        order.push('ownership');
        return { id: CHAT };
      });
      diagnostics.getMessageBundle.mockImplementation(async () => {
        order.push('message');
        return bundle(MESSAGE);
      });
      diagnostics.getChatBundles.mockImplementation(async () => {
        order.push('chat');
        return [];
      });
      await service.exportMessage(CHAT, MESSAGE, person(OWNER), 'json', 'full');
      await service.exportChat(CHAT, person(OWNER), 'json', 'full');

      expect(order).toEqual(['ownership', 'message', 'ownership', 'chat']);
      expect(diagnostics.getMessageBundle).toHaveBeenCalledWith({
        chatId: CHAT,
        authorisedAs: 'chat_owner',
        messageId: MESSAGE,
        level: 'full',
      });
      expect(diagnostics.getChatBundles).toHaveBeenCalledWith({ chatId: CHAT, authorisedAs: 'chat_owner', level: 'full' });
    });
  });

  describe.each(['shareable', 'full'] as const)('formats at level %s', (level) => {
    it('message json: the bundle, named with ids only', async () => {
      const file = await service.exportMessage(CHAT, MESSAGE, person(OWNER), 'json', level);
      expect(file.filename).toBe(`diagnostics-${MESSAGE}-${level}.json`);
      expect(file.contentType).toBe('application/json; charset=utf-8');
      expect(JSON.parse(file.body)).toMatchObject({ header: { level, ids: { messageId: MESSAGE, chatId: CHAT } } });
    });

    it('message md', async () => {
      const file = await service.exportMessage(CHAT, MESSAGE, person(OWNER), 'md', level);
      expect(file.filename).toBe(`diagnostics-${MESSAGE}-${level}.md`);
      expect(file.contentType).toBe('text/markdown; charset=utf-8');
      expect(file.body.startsWith(`# Data Agent diagnostics: message ${MESSAGE}`)).toBe(true);
    });

    it('chat json: an array in order', async () => {
      const file = await service.exportChat(CHAT, person(OWNER), 'json', level);
      expect(file.filename).toBe(`diagnostics-chat-${CHAT}-${level}.json`);
      expect(file.contentType).toBe('application/json; charset=utf-8');
      expect(JSON.parse(file.body).map((b: any) => b.header.ids.messageId)).toEqual(['m-1', 'm-2']);
    });

    it('chat jsonl: one bundle per line', async () => {
      const file = await service.exportChat(CHAT, person(OWNER), 'jsonl', level);
      expect(file.filename).toBe(`diagnostics-chat-${CHAT}-${level}.jsonl`);
      expect(file.contentType).toBe('application/x-ndjson; charset=utf-8');
      const lines = file.body.trimEnd().split('\n');
      expect(lines.map((l) => JSON.parse(l).header.ids.messageId)).toEqual(['m-1', 'm-2']);
    });

    it('chat md: the bundles separated by a rule', async () => {
      const file = await service.exportChat(CHAT, person(OWNER), 'md', level);
      expect(file.filename).toBe(`diagnostics-chat-${CHAT}-${level}.md`);
      const [first, second, ...rest] = file.body.split('# Data Agent diagnostics: message ').slice(1);
      expect(rest).toHaveLength(0);
      expect(first.startsWith('m-1')).toBe(true);
      expect(second.startsWith('m-2')).toBe(true);
      expect(file.body).toContain(`${DIAGNOSTICS_MARKDOWN_SEPARATOR}# Data Agent diagnostics: message m-2`);
    });
  });

  it('renders a chat without any finished answer as an empty file', async () => {
    diagnostics.getChatBundles.mockResolvedValue([]);
    expect((await service.exportChat(CHAT, person(OWNER), 'json', 'shareable')).body).toBe('[]');
    expect((await service.exportChat(CHAT, person(OWNER), 'md', 'shareable')).body).toBe('');
    expect((await service.exportChat(CHAT, person(OWNER), 'jsonl', 'shareable')).body.trim()).toBe('');
  });

  describe('audit', () => {
    it('message: ids, level, format, messageCount and scope, nothing else', async () => {
      await service.exportMessage(CHAT, MESSAGE, person(OWNER), 'md', 'full');
      expect(audits()).toEqual([
        {
          actorUserId: OWNER,
          action: 'data_agent.diagnostics_exported',
          targetType: 'data_chat_message',
          targetId: MESSAGE,
          meta: { chatId: CHAT, messageId: MESSAGE, level: 'full', format: 'md', messageCount: 1, scope: 'message' },
        },
      ]);
      expect(JSON.stringify(audits())).not.toContain(SECRET);
    });

    it('chat: the count of bundles, no message id', async () => {
      await service.exportChat(CHAT, person(OWNER), 'jsonl', 'shareable');
      expect(audits()).toEqual([
        {
          actorUserId: OWNER,
          action: 'data_agent.diagnostics_exported',
          targetType: 'data_chat',
          targetId: CHAT,
          meta: { chatId: CHAT, level: 'shareable', format: 'jsonl', messageCount: 2, scope: 'chat' },
        },
      ]);
    });

    it('a failing audit write does not fail the download, and the warning holds no content', async () => {
      prisma.auditEvent.create.mockRejectedValue(new Error('audit down'));
      await expect(service.exportMessage(CHAT, MESSAGE, person(OWNER), 'json', 'full')).resolves.toMatchObject({
        filename: `diagnostics-${MESSAGE}-full.json`,
      });
      await expect(service.exportChat(CHAT, person(OWNER), 'json', 'full')).resolves.toMatchObject({
        filename: `diagnostics-chat-${CHAT}-full.json`,
      });
      const warn = Logger.prototype.warn as jest.Mock;
      expect(warn).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(SECRET);
    });
  });
});
