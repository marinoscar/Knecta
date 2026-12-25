import type { Prisma } from '@prisma/client';
import { JobRecorder, type AlongsideWrite, type RecorderHooks } from '../../common/jobs/job-recorder';
import { initialSteps, type BuildKind, type BuildOutcome, type BuildReport, type BuildStatus, type BuildStep } from './build-steps';

export { JobClaimLostError as BuildClaimLostError } from '../../common/jobs/job-claim';
export { FINAL_WRITE_ATTEMPTS, PROGRESS_INTERVAL_MS, type AlongsideWrite } from '../../common/jobs/job-recorder';

/** The whole row: each write replaces it, so a failed write is repaired by the next one. */
export interface BuildSnapshot {
  ontologyId: string;
  /** Proves in every write that the build is still this worker's. It stays in the row when the build ends. */
  claimToken: string;
  kind: BuildKind;
  status: BuildStatus;
  steps: BuildStep[];
  report: BuildReport | null;
  startedByUserId: string | null;
  startedAt: Date;
  finishedAt: Date | null;
}

export type BuildRecorderHooks = RecorderHooks<BuildSnapshot>;

/**
 * Records the progress of one build (OB.4, #694) and proves that this process
 * still holds it (#772). Created by `OntologyBuildService`. For `proveIn`, the
 * caller has locked the ontology, which every claim locks first.
 */
export class OntologyBuildRecorder extends JobRecorder<BuildSnapshot> {
  constructor(state: BuildSnapshot, hooks: BuildRecorderHooks) {
    super({ id: state.ontologyId, token: state.claimToken, since: state.startedAt }, state, hooks);
  }

  /** A recorder that stores nothing, for a service built without the build table. */
  static unrecorded(ontologyId: string, kind: BuildKind, client: Prisma.TransactionClient): OntologyBuildRecorder {
    return new OntologyBuildRecorder(
      {
        ontologyId,
        claimToken: '',
        kind,
        status: 'running',
        steps: initialSteps(),
        report: null,
        startedByUserId: null,
        startedAt: new Date(),
        finishedAt: null,
      },
      { hold: async () => true, holdIn: async () => true, end: async (_snapshot, alongside) => alongside?.(client) },
    );
  }

  /** `end` with the report of a rebuild. `alongside` is the write of the ontology's new status: nobody reads a ready ontology with a running build. */
  finish<T = void>(status: BuildOutcome, report?: BuildReport, alongside?: AlongsideWrite<T>): Promise<T | undefined> {
    return this.end(status, { set: report ? { report } : {}, alongside });
  }
}
