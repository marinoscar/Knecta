/** SMQ.2 (#310): a run that fails outside the graph still gets a report. */
import { SemanticModelsService } from './semantic-models.service';

function setup(stored: Record<string, unknown>) {
  const prisma = {
    semanticModelRun: {
      findUnique: jest.fn().mockResolvedValue(stored),
      update: jest.fn(async ({ data }: any) => ({ ...stored, ...data })),
    },
  };
  return { service: new SemanticModelsService(prisma as any), prisma };
}

describe('SemanticModelsService.updateRunStatus report', () => {
  it('writes a minimal failed report when the run has none', async () => {
    const { service, prisma } = setup({ id: 'r', selectedTables: ['a', 'b'], report: null });
    const run = await service.updateRunStatus('r', 'failed', 'provider unavailable');
    const data = prisma.semanticModelRun.update.mock.calls[0][0].data;
    expect(data.report).toMatchObject({
      version: 1,
      outcome: 'failed',
      datasets: { selected: 2, generated: 0, failed: [] },
      validation: { fatal: ['provider unavailable'] },
      review: { ran: false, skippedReason: 'run_failed' },
    });
    expect(run.report).toEqual(data.report);
  });

  it('keeps a report the graph already wrote', async () => {
    const { service, prisma } = setup({ id: 'r', selectedTables: [], report: { version: 1, outcome: 'failed' } });
    await service.updateRunStatus('r', 'failed', 'x');
    expect(prisma.semanticModelRun.update.mock.calls[0][0].data.report).toBeUndefined();
  });

  it('writes no report for other statuses', async () => {
    const { service, prisma } = setup({ id: 'r', selectedTables: [], report: null });
    await service.updateRunStatus('r', 'executing');
    expect(prisma.semanticModelRun.update.mock.calls[0][0].data.report).toBeUndefined();
  });

  it('leaves a cancelled run cancelled when the aborted graph reports a failure (SMQ.14)', async () => {
    const { service, prisma } = setup({ id: 'r', status: 'cancelled', selectedTables: [], report: null });
    const run = await service.updateRunStatus('r', 'failed', 'Aborted');
    expect(prisma.semanticModelRun.update).not.toHaveBeenCalled();
    expect(run.status).toBe('cancelled');
  });

  it('getRunStatus reads the status, null for an unknown run (SMQ.14)', async () => {
    const { service, prisma } = setup({ id: 'r', status: 'executing' });
    expect(await service.getRunStatus('r')).toBe('executing');
    prisma.semanticModelRun.findUnique.mockResolvedValueOnce(null);
    expect(await service.getRunStatus('x')).toBeNull();
  });
});
