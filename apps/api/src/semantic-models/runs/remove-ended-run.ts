import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma, type RunStatus } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import { runEvidenceDeletes } from '../evidence/evidence-rows';

const notFound = () => new NotFoundException('Run not found');

/**
 * Deletes a run that failed or was cancelled, and the evidence it found for a
 * model that was not made: that would stay with no owner. One transaction under
 * the lock of the run (#1430), so that evidence being stored for it on any
 * server waits, and then finds no run. Returns the status it had.
 */
export async function removeEndedRun(prisma: PrismaService, id: string): Promise<RunStatus> {
  const run = await prisma.semanticModelRun.findUnique({ where: { id }, select: { status: true } });
  if (!run) throw notFound();
  // Read before the lock: a run that ended is not started again
  if (!['failed', 'cancelled'].includes(run.status)) throw new BadRequestException('Only failed or cancelled runs can be deleted');
  try {
    await prisma.$transaction([
      prisma.$queryRaw`SELECT 1 FROM semantic_model_runs WHERE id = ${id}::uuid FOR UPDATE`,
      ...runEvidenceDeletes(prisma, { id }),
      prisma.semanticModelRun.delete({ where: { id } }),
    ]);
  } catch (error) {
    // Another request deleted it first
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') throw notFound();
    throw error;
  }
  return run.status;
}
