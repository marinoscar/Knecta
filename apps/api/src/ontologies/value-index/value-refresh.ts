/**
 * The stored progress of a value index refresh (#825): the one row of
 * `ontology_value_refreshes` per ontology. Counts and codes only: never a
 * value or the name of a field. No Nest dependency, so that the settings and
 * the deletion can end a live refresh.
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import type { JobState } from '../../common/jobs/job-recorder';
import { interruptSteps, JobSteps, resumeSteps, type JobStep } from '../../common/jobs/job-steps';

/** The job type, and `kind` of its view. */
export const VALUE_REFRESH = 'value_refresh';
/** Body code of the 409 of a second refresh. */
export const VALUE_INDEX_REFRESHING = 'VALUE_INDEX_REFRESHING';
export const INDEX_FIELDS = 'index_fields';

export const VALUE_REFRESH_CODES = ['model_source_missing'] as const;
export const REFRESH_STEPS = new JobSteps([{ key: INDEX_FIELDS, weight: 100 }], VALUE_REFRESH_CODES);

/** What a refresh did. */
export interface RefreshCounts {
  fieldsIndexed: number;
  fieldsSkipped: number;
  valuesStored: number;
}

export interface RefreshState extends JobState, Partial<RefreshCounts> {
  /** `partial` cannot happen: there is one step. */
  status: 'running' | 'completed' | 'failed' | 'cancelled';
}

const asJson = (steps: JobStep[]) => steps as unknown as Prisma.InputJsonValue;

/** The columns of a snapshot; each write is a sign of life too. */
export const toRefreshRow = ({ steps, ...columns }: RefreshState) => ({ ...columns, steps: asJson(steps), heartbeatAt: new Date() });

/** A refresh that nobody works on any more. */
export const interruptedRefresh = (steps: unknown) => ({
  status: 'failed' as const,
  steps: asJson(interruptSteps(REFRESH_STEPS.parse(steps), 'interrupted')),
  errorCode: 'interrupted',
  finishedAt: new Date(),
  claimToken: null,
});

/**
 * Ends the live refreshes, of one ontology or of all, whichever process runs
 * them: without its token a worker stops before its next field. A write under
 * way holds the row until it commits, so after this returns no refresh stores
 * another value.
 */
export async function cancelValueRefreshes(prisma: PrismaClient, ontologyId?: string): Promise<void> {
  const live = await prisma.ontologyValueRefresh.findMany({
    where: { status: 'running', ...(ontologyId && { ontologyId }) },
    select: { ontologyId: true, claimToken: true, steps: true },
  });
  for (const { ontologyId: id, claimToken, steps } of live ?? []) {
    await prisma.ontologyValueRefresh.updateMany({
      // The token: not a refresh that started after this one
      where: { ontologyId: id, status: 'running', claimToken },
      data: { status: 'cancelled', steps: asJson(resumeSteps(REFRESH_STEPS.parse(steps))), finishedAt: new Date(), claimToken: null },
    });
  }
}
