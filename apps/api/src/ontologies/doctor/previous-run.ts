import type { OntologyDoctorRun } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';

/** The completed run before a run, of either tier: a finding it does not have is new. */
export async function previousCompletedRunId(
  prisma: PrismaService,
  run: Pick<OntologyDoctorRun, 'id' | 'ontologyId' | 'createdAt'>,
): Promise<string | null> {
  const previous = await prisma.ontologyDoctorRun.findFirst({
    where: { ontologyId: run.ontologyId, status: 'completed', id: { not: run.id }, createdAt: { lt: run.createdAt } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true },
  });
  return previous?.id ?? null;
}
