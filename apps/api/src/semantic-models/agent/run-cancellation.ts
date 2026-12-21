/**
 * Cancelling a generation run (SMQ.14, #322).
 *
 * `POST /api/semantic-models/runs/:runId/cancel` sets the run to `cancelled`.
 * The SSE controller watches the status and aborts the graph; the end nodes
 * (`persist_model`, `fail_run`) check it again so that a cancelled run never
 * stores a model nor turns back into `completed` or `failed`.
 */

/** Thrown inside the persist transaction when the run was cancelled meanwhile; the transaction rolls back. */
export class RunCancelledError extends Error {
  constructor(readonly runId: string) {
    super(`Run ${runId} was cancelled`);
    this.name = 'RunCancelledError';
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
