/**
 * The columns a background job keeps for itself in its row (epic #812): who
 * holds it, its sign of life, and what it was asked. They mean nothing to a
 * client, so no response, share, tool result or export holds them.
 * `test/architecture/job-columns.spec.ts` fails for one that is not listed.
 */
export const JOB_COLUMNS = ['claimToken', 'heartbeatAt', 'heartbeatFast', 'cancelRequestedAt', 'stopRequestedAt', 'answerNowRequestedAt'] as const;

export type JobColumn = (typeof JOB_COLUMNS)[number];

/** A row as a client may see it. */
export type WithoutJobColumns<T> = Omit<T, JobColumn>;

/** The row without its job columns. Every service that returns a whole row of a job table passes it through here. */
export function withoutJobColumns<T extends object>(row: T): WithoutJobColumns<T> {
  const rest: Partial<Record<JobColumn, unknown>> = { ...row };
  for (const column of JOB_COLUMNS) delete rest[column];
  return rest as WithoutJobColumns<T>;
}
