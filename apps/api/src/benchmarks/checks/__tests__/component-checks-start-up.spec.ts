/** #829: the start of an API process ends the check runs that nobody works on, and no other. */
import { JobRunner } from '../../../common/jobs/job-runner';
import { CHECK_STEPS, ComponentChecksService, INTERRUPTED_MESSAGE } from '../component-checks.service';

const MINUTE = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);

function row(id: string, over: Record<string, unknown>) {
  return { id, status: 'running', steps: CHECK_STEPS.initial(), claimToken: 'other-process', startedAt: ago(10 * MINUTE), ...over } as any;
}

/** The parts of a Prisma filter that the service uses. */
function matches(record: any, where: any): boolean {
  return Object.entries(where).every(([key, want]: [string, any]) => {
    if (key === 'OR') return want.some((w: any) => matches(record, w));
    if (want && typeof want === 'object' && 'lt' in want) return record[key] !== null && record[key] < want.lt;
    if (want && typeof want === 'object' && 'not' in want) return record[key] !== want.not;
    return record[key] === want;
  });
}

it('a run of another process with a recent heartbeat goes on; one that is silent or was given back is ended', async () => {
  const rows = [
    row('live', { heartbeatAt: ago(5_000) }),
    row('silent', { heartbeatAt: ago(5 * MINUTE) }),
    row('given-back', { heartbeatAt: ago(5_000), claimToken: null }),
    row('older-version', { heartbeatAt: null }),
  ];
  const prisma: any = {
    benchmarkCheckRun: {
      findMany: jest.fn(async ({ where }: any) => rows.filter((r) => matches(r, where))),
      findFirst: jest.fn(async ({ where }: any) => rows.find((r) => matches(r, where)) ?? null),
      update: jest.fn(async ({ where, data }: any) => Object.assign(rows.find((r) => matches(r, where)), data)),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const found = rows.filter((r) => matches(r, where));
        found.forEach((r) => Object.assign(r, data));
        return { count: found.length };
      }),
    },
  };
  prisma.$transaction = jest.fn(async (work: any) => work(prisma));
  const runner = new JobRunner();
  const checks = new ComponentChecksService(prisma, {} as any, {} as any, {} as any, {} as any, {} as any, undefined, runner);

  // What Nest calls at the start: the hook of every provider that has one
  for (const provider of [checks, runner] as any[]) await provider.onApplicationBootstrap?.();
  // The first round of the sweep, which the start does not wait for
  await new Promise((resolve) => setImmediate(resolve));
  await runner.shutdown();

  expect(rows.map(({ id, status }) => [id, status])).toEqual([
    ['live', 'running'],
    ['silent', 'failed'],
    ['given-back', 'failed'],
    ['older-version', 'running'],
  ]);
  expect(rows[0].results).toBeUndefined();
  expect(rows[1]).toMatchObject({ errorCode: 'interrupted', results: { checks: [], error: INTERRUPTED_MESSAGE } });
});
