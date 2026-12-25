/**
 * Cancelling a generation run (SMQ.14, #322).
 *
 * `POST /api/semantic-models/runs/:runId/cancel` sets the run to `cancelled`.
 * The SSE controller watches the status and aborts the graph; the end nodes
 * (`persist_model`, `fail_run`) check it again so that a cancelled run never
 * stores a model nor turns back into `completed` or `failed`.
 *
 * The same holds for a run ended as `interrupted` for a worker that was only
 * slow (#819): every write that ends a run is conditional on it being live.
 */
import { Prisma, type SemanticModelRun } from '@prisma/client';

/** Statuses of a run that has not ended. A run is claimed once, so while it has one its worker still holds it. */
export const LIVE_RUN_STATUSES = ['pending', 'planning', 'executing'] as const;

/** The condition of a write that ends a run. */
export const liveRun = (runId: string) => ({ id: runId, status: { in: [...LIVE_RUN_STATUSES] } });

/** Thrown inside the persist transaction when the run ended meanwhile (cancelled, interrupted); the transaction rolls back. */
export class RunEndedError extends Error {
  constructor(readonly runId: string) {
    super(`Run ${runId} has already ended`);
    this.name = 'RunEndedError';
  }
}

/** Writes the end of a live run; null when it had ended already, and then nothing is written. */
export async function endLiveRun(
  prisma: Pick<Prisma.TransactionClient, 'semanticModelRun'>,
  runId: string,
  data: Prisma.SemanticModelRunUncheckedUpdateInput,
): Promise<{ run: SemanticModelRun } | null> {
  try {
    return { run: await prisma.semanticModelRun.update({ where: liveRun(runId), data }) };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') return null;
    throw error;
  }
}

/** How often the SSE controller reads the run status while the graph runs. */
export const CANCEL_POLL_MS = 2000;

interface RunStatusReader {
  semanticModelRun: {
    findUnique(args: { where: { id: string }; select: { status: true } }): Promise<{ status: string } | null>;
  };
}

/** True when the run row says `cancelled`. A missing row is not a cancellation. */
export async function isRunCancelled(prisma: RunStatusReader, runId: string): Promise<boolean> {
  const row = await prisma.semanticModelRun.findUnique({ where: { id: runId }, select: { status: true } });
  return row?.status === 'cancelled';
}
