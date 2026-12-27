/** Shared by the two things that start a check-up without a person asking: the schedule and the triggers (OD.13, #581). */
import type { HttpAdapterHost } from '@nestjs/core';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';

/** Limit of a start decision, the wait for the lock included. */
const START_DECISION_TIMEOUT_MS = 30_000;

/**
 * The ontologies that get check-ups without a person asking. Those of a benchmark
 * suite are managed by the suite: only a person examines them. One without a
 * semantic model has no data to examine (BF.1).
 */
export const EXAMINED_AUTOMATICALLY = {
  semanticModel: { isNot: null },
  benchmarkSuiteInstalls: { none: {} },
  benchmarkGeneratedInstalls: { none: {} },
} satisfies Prisma.OntologyWhereInput;

/**
 * Runs `decide` (is a check-up needed? then start it) while no other process
 * decides for the same ontology. Without it, a second process could look
 * before the first one's run exists and start after that run has ended.
 */
export function withStartLock<T>(prisma: PrismaService, ontologyId: string, decide: () => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`ontology_doctor:${ontologyId}`}::text, 0))`;
      return decide();
    },
    { timeout: START_DECISION_TIMEOUT_MS },
  );
}

/**
 * False in a maintenance command, which loads the application without a
 * server: it exits when its own work is done and would cut a check-up short, and the
 * live runs it finds belong to the API running beside it.
 */
export const servesRequests = (host: HttpAdapterHost | undefined): boolean => !host || Boolean(host.httpAdapter);
