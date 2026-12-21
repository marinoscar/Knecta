/**
 * Replays the semantic model generation graph with a stubbed chat model and a
 * stubbed discovery service (no warehouse, no paid call) and returns the
 * document handed to Prisma: the "replayed generated model" of the Ossie 0.3
 * conformance check (SMQ.17, #325). The stubs are shared with
 * `agent/__tests__/ossie-generation.spec.ts` (SMQ.4) through
 * `agent/__tests__/helpers/generation-stubs.ts` (profile_tables and
 * describe_datasets, SMQ.6).
 */
import { runGeneration } from '../../../__tests__/helpers/generation-stubs';

export const replayGeneration = runGeneration;

/** The model document the replayed generation would store. */
export async function replayGeneratedModel(): Promise<Record<string, unknown>> {
  const { prisma } = await replayGeneration({ source: 'database_constraint', confidence: 'high', overlap_ratio: 1 });
  if (prisma.semanticModel.create.mock.calls.length !== 1) {
    // SMQ.2: a fatal issue (structural or Ossie schema) ends the run as failed with no model stored
    const runUpdate = (prisma.semanticModelRun.update.mock.calls[0] as any[] | undefined)?.[0]?.data;
    throw new Error(
      `The replayed generation did not store a model (run status ${String(runUpdate?.status)}, ` +
        `fatal: ${JSON.stringify(runUpdate?.report?.validation?.fatal ?? [])})`,
    );
  }
  return (prisma.semanticModel.create.mock.calls[0] as any[])[0].data.model;
}
