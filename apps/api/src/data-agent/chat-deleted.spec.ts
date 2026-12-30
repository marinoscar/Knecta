import { openAccess } from '../../test/helpers/open-access';
import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DataAgentService } from './data-agent.service';
import { ChatDeletedError } from './chat-deleted';
import { fixedModelChoice } from '../../test/helpers/model-choice';

const gone = (code: string) => new Prisma.PrismaClientKnownRequestError('x', { code, clientVersion: 'test' });

describe('an answer whose chat was deleted while it ran (#747)', () => {
  const setup = () => {
    const prisma: any = {
      dataChatMessage: { update: jest.fn().mockRejectedValue(gone('P2025')), findUnique: jest.fn().mockResolvedValue(null) },
      llmTrace: { createMany: jest.fn().mockRejectedValue(gone('P2003')) },
      auditEvent: { create: jest.fn() },
    };
    return { prisma, service: new DataAgentService(prisma, {} as any, openAccess(prisma), fixedModelChoice()) };
  };
  beforeEach(() => void jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('the end of the message says so and writes no audit row', async () => {
    const { prisma, service } = setup();
    await expect(service.updateAssistantMessage('m-1', 'x', {}, 'complete')).rejects.toBeInstanceOf(ChatDeletedError);
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  });

  it('its traces are dropped without an error; any other error is passed on', async () => {
    const { prisma, service } = setup();
    const trace: any = { startedAt: 0, completedAt: 0, promptMessages: [], purpose: 'answer' };
    await expect(service.persistTraces('m-1', [trace])).resolves.toBeUndefined();
    prisma.llmTrace.createMany.mockRejectedValue(gone('P2002'));
    await expect(service.persistTraces('m-1', [trace])).rejects.toMatchObject({ code: 'P2002' });
  });
});
