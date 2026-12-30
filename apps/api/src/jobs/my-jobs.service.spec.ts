import { openAccess } from '../../test/helpers/open-access';
import { Logger } from '@nestjs/common';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { JobRunner } from '../common/jobs/job-runner';
import type { JobProgressView, JobStatus } from '../common/jobs/job-steps';
import { MY_JOBS_ENDED_MS, MY_JOBS_LIMIT, type MyJobRow, type MyJobsQuery, type MyJobsReader } from '../common/jobs/my-jobs';
import { MyJobsService } from './my-jobs.service';

const READ_ONTOLOGIES = PERMISSIONS.ONTOLOGIES_READ;
const READ_MODELS = PERMISSIONS.SEMANTIC_MODELS_READ;
const start = Date.UTC(2026, 11, 25, 8);

/** `minute`: when it started. */
function row(id: string, minute: number, status: JobStatus = 'completed', extra: object = {}): MyJobRow {
  const progress: JobProgressView = {
    kind: 'k',
    status,
    percent: 10,
    stepIndex: 1,
    stepCount: 1,
    steps: [{ key: 'one', state: 'running', done: 1, total: 10, errorCode: null }],
    startedAt: new Date(start + minute * 60_000).toISOString(),
    finishedAt: null,
    updatedAt: new Date(start).toISOString(),
    startedBy: null,
    errorCode: null,
    canCancel: false,
    canRetry: false,
    ...extra,
  };
  return { id, subject: { kind: 'ontology', id, name: 'Ventas' }, progress, href: `/ontologies/${id}` };
}

describe('MyJobsService', () => {
  let jobs: JobRunner;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    jobs = new JobRunner();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  function type(name: string, mine?: MyJobsReader | MyJobRow[]) {
    const reader = Array.isArray(mine) ? { permission: READ_ONTOLOGIES, listMine: jest.fn(async (_: MyJobsQuery) => mine) } : mine;
    jobs.register({ name, noun: name, findAbandoned: async () => [], onAbandoned: 'interrupt', recover: async () => false, release: async () => 0, mine: reader });
    return reader?.listMine as jest.Mock;
  }
  const list = (permissions: string[] = [READ_ONTOLOGIES]) => new MyJobsService(jobs, openAccess({})).list({ id: 'lucia', roles: ['viewer'], permissions });
  const ids = async () => (await list()).items.map(({ id }) => id);

  it('puts the jobs of every type together, newest first', async () => {
    type('a', [row('a1', 1), row('a3', 3)]);
    type('b', [row('b2', 2, 'running'), row('b4', 4)]);
    type('not_listed');
    const { items, unavailable } = await list();
    expect(items.map((job) => [job.type, job.id])).toEqual([['b', 'b4'], ['a', 'a3'], ['b', 'b2'], ['a', 'a1']]);
    expect(unavailable).toEqual([]);
  });

  it('asks each type for this person, the last 24 hours and at most 20', async () => {
    const read = type('a', []);
    await list();
    expect(read).toHaveBeenCalledTimes(1);
    const [{ userId, since, take }] = read.mock.calls[0];
    expect([userId, take]).toEqual(['lucia', 20]);
    expect(Math.abs(Date.now() - MY_JOBS_ENDED_MS - since.getTime())).toBeLessThan(5_000);
  });

  it('gives at most 20, and never leaves out one that runs for a later one that ended', async () => {
    type('a', [row('live', 0, 'running'), row('queued', 1, 'queued')]);
    type('b', Array.from({ length: 30 }, (_, i) => row(`b${i + 2}`, i + 2)));
    const found = await ids();
    expect(found).toHaveLength(MY_JOBS_LIMIT);
    expect(found.slice(0, 2)).toEqual(['b31', 'b30']);
    expect(found.slice(-3)).toEqual(['b14', 'queued', 'live']);
  });

  it('does not read a type without the permission to read what it works on, and does not call it unavailable', async () => {
    const ontologies = type('a', [row('a1', 1)]);
    const models = type('b', { permission: READ_MODELS, listMine: jest.fn(async () => [row('b1', 1)]) });
    expect(await list([READ_MODELS])).toMatchObject({ items: [{ id: 'b1' }], unavailable: [] });
    expect(ontologies).not.toHaveBeenCalled();
    expect(await list([])).toEqual({ items: [], unavailable: [] });
    expect(models).toHaveBeenCalledTimes(1);
  });

  it('names a type that fails, logs its error class only, and gives the others', async () => {
    type('works', [row('a1', 1)]);
    type('broken', { permission: READ_ONTOLOGIES, listMine: async () => Promise.reject(new TypeError('SELECT secreto')) });
    type('also_broken', {
      permission: READ_ONTOLOGIES,
      listMine: () => {
        throw new Error('secreto');
      },
    });
    expect(await list()).toMatchObject({ items: [{ id: 'a1' }], unavailable: ['also_broken', 'broken'] });
    const lines = warn.mock.calls.map(([line]) => line);
    expect(lines).toContain('Could not read the broken jobs of user lucia (TypeError)');
    expect(lines.join()).not.toContain('secreto');
  });

  it('uses the type its read gives, when it gives one', async () => {
    type('SomeService', { type: 'some_job', permission: READ_ONTOLOGIES, listMine: async () => [row('a1', 1)] });
    expect((await list()).items[0].type).toBe('some_job');
  });

  it('sends the fields of the common view only, and leaves out a job without steps', async () => {
    const step = { key: 'one', state: 'done', done: 1, total: 1, errorCode: null, note: 'secreto' };
    type('a', [
      { ...row('a1', 1, 'running', { failedTables: ['secreto'], tokensUsed: {}, steps: [step] }), result: 'secreto' } as MyJobRow,
      { ...row('old', 2), progress: null },
    ]);
    const { items } = await list();
    expect(items).toHaveLength(1);
    expect(Object.keys(items[0]).sort()).toEqual(['href', 'id', 'progress', 'subject', 'type']);
    expect(Object.keys(items[0].progress).sort()).toEqual(
      ['canCancel', 'canRetry', 'errorCode', 'finishedAt', 'kind', 'percent', 'startedAt', 'startedBy', 'status', 'stepCount', 'stepIndex', 'steps', 'updatedAt'],
    );
    expect(JSON.stringify(items)).not.toContain('secreto');
  });
});
