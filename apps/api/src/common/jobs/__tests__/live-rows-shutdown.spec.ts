/** #819, #820: SIGTERM ends the rows of all three kinds: each registers with the one `JobRunner`, which `main.ts` shuts down before the exit. */
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { LiveAnswersService } from '../../../data-agent/live-answers.service';
import { LiveImportRunsService } from '../../../data-imports/live-import-runs.service';
import { LiveSemanticRunsService } from '../../../semantic-models/runs/live-semantic-runs.service';
import { JobRunner } from '../job-runner';

const SRC = join(__dirname, '../../..');

/** The classes under `src` that extend `LiveRows`. */
function kinds(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return kinds(path);
    if (!entry.name.endsWith('.ts') || entry.name.endsWith('.spec.ts')) return [];
    return [...readFileSync(path, 'utf8').matchAll(/class (\w+) extends LiveRows</g)].map((m) => m[1]);
  });
}

describe('SIGTERM and live rows', () => {
  const prismaStub = {} as never;

  it('main.ts shuts down the job runner before the exit', () => {
    const main = readFileSync(join(SRC, 'main.ts'), 'utf8');
    expect(main).toContain('const jobs = app.get(JobRunner, { strict: false });');
    expect(main.match(/beforeExit\(.*\);/g)).toEqual(['beforeExit(() => jobs.shutdown());']);
  });

  it('every kind of live row registers with the runner it is given, so that one shutdown reaches all', () => {
    const jobs = new JobRunner();
    const register = jest.spyOn(jobs, 'register');
    for (const Kind of [LiveAnswersService, LiveImportRunsService, LiveSemanticRunsService]) {
      new Kind(prismaStub, undefined, jobs);
    }
    expect(register.mock.calls.map(([type]) => type.name).sort()).toEqual(kinds().sort());
    expect(kinds().sort()).toEqual(['LiveAnswersService', 'LiveImportRunsService', 'LiveSemanticRunsService']);
  });

  it('a SIGTERM ends a held row as interrupted before the process exits', async () => {
    // The limit's timer would outlive the test: `process.exit` is a stand-in here
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    const handlers: Record<string, () => void> = {};
    jest.spyOn(process, 'on').mockImplementation(((signal: string, handler: () => void) => {
      handlers[signal] = handler;
      return process;
    }) as never);
    const order: string[] = [];
    const exit = jest.spyOn(process, 'exit').mockImplementation((() => void order.push('exit')) as never);
    const prisma = {
      dataChatMessage: {
        findUnique: jest.fn().mockResolvedValue({ chatId: 'c', metadata: { claimed: true }, chat: { ontologyId: 'o', benchmarkId: null } }),
        updateMany: jest.fn(async () => (order.push('ended'), { count: 1 })),
      },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    let beforeExit!: typeof import('../../shutdown').beforeExit;
    // Its own copy: `shutdown.ts` remembers that the process is already going
    jest.isolateModules(() => {
      ({ beforeExit } = require('../../shutdown'));
    });
    const jobs = new JobRunner();
    const rows = new LiveAnswersService(prisma as never, undefined, jobs);
    beforeExit(() => jobs.shutdown());
    rows.hold('message-1');

    handlers.SIGTERM();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    expect(order).toEqual(['ended', 'exit']);
    expect(exit).toHaveBeenCalledWith(143);
    expect(prisma.dataChatMessage.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'failed', metadata: { error: 'interrupted' } }) }),
    );
    jest.useRealTimers();
    jest.restoreAllMocks();
  });
});
