import { Injectable, Logger } from '@nestjs/common';
import type { PersonActor } from '../access/access-actor';
import { AccessService } from '../access/access.service';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { JobRunner } from '../common/jobs/job-runner';
import { isLive, type JobProgressView } from '../common/jobs/job-steps';
import { ago } from '../common/jobs/job-timing';
import { MY_JOBS_ENDED_MS, MY_JOBS_LIMIT, type MyJob, type MyJobsReader } from '../common/jobs/my-jobs';
import { errorKind } from '../common/utils/error-kind';

export interface MyJobs {
  items: MyJob[];
  /** Types that could not be read. */
  unavailable: string[];
}

/** Only the fields every job has: the view of a type may hold more, such as names of tables. */
const plainProgress = (view: JobProgressView): JobProgressView => ({
  kind: view.kind,
  status: view.status,
  percent: view.percent,
  stepIndex: view.stepIndex,
  stepCount: view.stepCount,
  steps: view.steps.map(({ key, state, done, total, errorCode }) => ({ key, state, done, total, errorCode })),
  startedAt: view.startedAt,
  finishedAt: view.finishedAt,
  updatedAt: view.updatedAt,
  startedBy: view.startedBy,
  errorCode: view.errorCode,
  canCancel: view.canCancel,
  canRetry: view.canRetry,
});

const newestFirst = (a: MyJob, b: MyJob) => b.progress.startedAt.localeCompare(a.progress.startedAt);
/** What the limit keeps: the jobs that run, then those that started last. */
const liveThenNewest = (a: MyJob, b: MyJob) =>
  Number(isLive(b.progress.status)) - Number(isLive(a.progress.status)) || newestFirst(a, b);

/**
 * `GET /api/jobs/mine` (#830): the work a person started, over every job type
 * whose registration has a `mine` read. One bounded query per type, in
 * parallel; a type that fails does not fail the others and is named in the
 * answer. Polled every few seconds: a read, with no audit entry and no log
 * line unless a type fails, and then ids and error classes only.
 */
@Injectable()
export class MyJobsService {
  private readonly logger = new Logger(MyJobsService.name);

  constructor(
    private readonly jobs: JobRunner,
    private readonly access: AccessService,
  ) {}

  async list(user: Pick<RequestUser, 'id' | 'roles' | 'permissions'>): Promise<MyJobs> {
    const unavailable: string[] = [];
    const since = ago(MY_JOBS_ENDED_MS);
    const lists = await Promise.all(
      this.jobs.registered().map(async ({ name, mine }) => {
        if (!mine || !user.permissions.includes(mine.permission)) return [];
        const type = mine.type ?? name;
        try {
          return await this.read(type, mine, user.id, since);
        } catch (error) {
          this.logger.warn(`Could not read the ${type} jobs of user ${user.id} (${errorKind(error)})`);
          unavailable.push(type);
          return [];
        }
      }),
    );
    return {
      items: await this.withReachableNames(user, lists.flat().sort(liveThenNewest).slice(0, MY_JOBS_LIMIT).sort(newestFirst)),
      unavailable: unavailable.sort(),
    };
  }

  /** The jobs without the name of an ontology or a semantic model the person no longer reaches (ACC.7, #1381). One query per kind. */
  private async withReachableNames(user: PersonActor, items: MyJob[]): Promise<MyJob[]> {
    const idsOf = (kind: string) => [...new Set(items.flatMap(({ subject }) => (subject.kind === kind && subject.id ? [subject.id.toLowerCase()] : [])))];
    const [ontologies, models] = await Promise.all([
      this.access.levelsOf(user, 'ontology', idsOf('ontology')),
      this.access.levelsOf(user, 'semantic_model', idsOf('semantic_model')),
    ]);
    const reachable: Partial<Record<string, ReadonlyMap<string, unknown>>> = { ontology: ontologies, semantic_model: models };
    return items.map((job) => {
      const { kind, id } = job.subject;
      const own = reachable[kind];
      return !own || !id || own.has(id.toLowerCase()) ? job : { ...job, subject: { ...job.subject, name: null } };
    });
  }

  private async read(type: string, mine: MyJobsReader, userId: string, since: Date): Promise<MyJob[]> {
    const rows = await mine.listMine({ userId, since, take: MY_JOBS_LIMIT });
    return rows.flatMap(({ type: own, id, subject, progress, href }) =>
      progress ? [{ type: own ?? type, id, subject: { kind: subject.kind, id: subject.id, name: subject.name }, progress: plainProgress(progress), href }] : [],
    );
  }
}
