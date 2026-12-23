/** Shared by the two things that start a check-up without a person asking: the schedule and the triggers (OD.13, #581). */
import type { HttpAdapterHost } from '@nestjs/core';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';

/** Injection token of the clock (`() => Date`); tests provide a fixed one. */
export const DOCTOR_CLOCK = 'DOCTOR_CLOCK';

/** Limit of a start decision, the wait for the lock included. */
const START_DECISION_TIMEOUT_MS = 30_000;

/** The ontologies of a benchmark suite are managed by the suite: only a person examines them. */
export const NOT_A_BENCHMARK_ONTOLOGY = {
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
