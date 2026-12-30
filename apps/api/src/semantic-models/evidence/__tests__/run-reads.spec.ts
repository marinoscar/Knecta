/** The sources on which a run read statements (#1350). */
import type { PrismaService } from '../../../prisma/prisma.service';
import { sourcesReadByRuns } from '../run-reads';

describe('sourcesReadByRuns', () => {
  it('asks for the reads of these runs of this model that parsed a statement, ids and source keys only', async () => {
    const reads = [{ runId: 'run-1', sourceKey: null }];
    const findMany = jest.fn(async () => reads);
    const prisma = { semanticModelEvidenceRead: { findMany } } as unknown as PrismaService;

    await expect(sourcesReadByRuns(prisma, 'model-1', ['run-1', 'run-2'])).resolves.toBe(reads);
    expect(findMany).toHaveBeenCalledWith({
      where: { semanticModelId: 'model-1', runId: { in: ['run-1', 'run-2'] }, status: { in: ['read', 'partial'] }, statementsParsed: { gt: 0 } },
      select: { runId: true, sourceKey: true },
    });
  });
});
