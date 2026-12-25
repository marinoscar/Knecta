/** #819: SIGTERM ends the rows of all three kinds: `main.ts` registers each, and `beforeExit` runs it before the exit. */
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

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
  it('main.ts registers every kind of live row to be ended before the exit', () => {
    const main = readFileSync(join(SRC, 'main.ts'), 'utf8');
    const registered = /for \(const type of \[([^\]]+)\]\) \{\s*const rows = [^\n]+\s*beforeExit\(\(\) => rows\.onModuleDestroy\(\)\);/.exec(main);
    expect(registered?.[1].split(',').map((name) => name.trim()).sort()).toEqual(kinds().sort());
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
    let LiveAnswersService!: typeof import('../../../data-agent/live-answers.service').LiveAnswersService;
    jest.isolateModules(() => {
      ({ beforeExit } = require('../../shutdown'));
      ({ LiveAnswersService } = require('../../../data-agent/live-answers.service'));
    });
    const rows = new LiveAnswersService(prisma as never);
    beforeExit(() => rows.onModuleDestroy());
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
