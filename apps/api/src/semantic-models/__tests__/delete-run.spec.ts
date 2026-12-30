/** #1430: a run goes with its evidence, in one transaction and under its lock. */
import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SemanticModelsService } from '../semantic-models.service';
import { asAdmin } from '../../../test/helpers/people';

const RUN = '123e4567-e89b-12d3-a456-4266141740bb';
const USER = '11111111-1111-4111-8111-111111111111';

function setup(status: string | null) {
  const prisma = {
    $queryRaw: jest.fn((sql: readonly string[]) => (sql.join('?').includes('FOR UPDATE') ? 'lock' : 'read')),
    semanticModelEvidenceClaim: { deleteMany: jest.fn(() => 'claims') },
    semanticModelEvidenceRead: { deleteMany: jest.fn(() => 'reads') },
    semanticModelRun: { findUnique: jest.fn(async () => status && { status }), delete: jest.fn(() => 'run') },
    auditEvent: { create: jest.fn(async () => undefined) },
    $transaction: jest.fn(async (statements: string[]) => statements),
  };
  const service: SemanticModelsService = new (SemanticModelsService as any)(prisma);
  return { service, prisma };
}

describe('deleteRun', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'log').mockImplementation());
  afterEach(() => jest.restoreAllMocks());

  it('locks the run, then deletes the evidence of no model and the run, in one transaction', async () => {
    const { service, prisma } = setup('failed');

    await service.deleteRun(RUN, asAdmin(USER));

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).toHaveBeenCalledWith(['lock', 'claims', 'reads', 'run']);
    expect(prisma.semanticModelRun.delete).toHaveBeenCalledWith({ where: { id: RUN } });
    expect(prisma.auditEvent.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    [null, 404],
    ['executing', 400],
    ['completed', 400],
  ])('deletes nothing of a run that is %s', async (status, expected) => {
    const { service, prisma } = setup(status);

    await expect(service.deleteRun(RUN, asAdmin(USER))).rejects.toMatchObject({ status: expected });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('404 without an audit row when another request deleted it first', async () => {
    const { service, prisma } = setup('failed');
    prisma.$transaction.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('gone', { code: 'P2025', clientVersion: 'x' }));

    await expect(service.deleteRun(RUN, asAdmin(USER))).rejects.toMatchObject({ status: 404 });

    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  });
});
