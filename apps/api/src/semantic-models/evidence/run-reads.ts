import type { PrismaService } from '../../prisma/prisma.service';

/** The sources of a model on which these runs read statements (#1350). `sourceKey` is null for a SQL file. */
export const sourcesReadByRuns = (prisma: PrismaService, semanticModelId: string, runIds: string[]): Promise<{ runId: string | null; sourceKey: string | null }[]> =>
  prisma.semanticModelEvidenceRead.findMany({
    where: { semanticModelId, runId: { in: runIds }, status: { in: ['read', 'partial'] }, statementsParsed: { gt: 0 } },
    select: { runId: true, sourceKey: true },
  });
