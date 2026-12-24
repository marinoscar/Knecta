import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ABANDONED_CHECK_INTERVAL_MS, CLAIM_STALE_MS } from '../../worker-claim';
import { CREATION_INTERRUPTED_MESSAGE, initialSteps } from '../build-steps';
import { BuildClaimLostError } from '../ontology-build-recorder';
import { OntologyBuildService } from '../ontology-build.service';

const running = (upTo: number) =>
  initialSteps().map((s, i) => ({ ...s, state: i < upTo ? 'done' : i === upTo ? 'running' : 'waiting' }));

describe('OntologyBuildService', () => {
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;
  let table: any;
  let ontologies: any;
  let prisma: any;
  let service: OntologyBuildService;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    table = {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue({ steps: running(1) }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };
    ontologies = {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue({ status: 'creating', build: null }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };
    prisma = { ontologyBuild: table, ontology: ontologies, $executeRaw: jest.fn(), $transaction: jest.fn((work: any) => work(prisma)) };
    service = new OntologyBuildService(prisma);
  });
  afterEach(async () => {
    await service.onModuleDestroy();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const start = (id = 'ont-1') => {
    const { row, start: record } = service.creation('user-1');
    return { row, recorder: record(id) };
  };

  it('the row of a creation is a running build with a token and a sign of life', () => {
    const { row, recorder } = start();
    expect(row).toEqual({
      claimToken: expect.stringMatching(/^[0-9a-f-]{36}$/),
      heartbeatAt: expect.any(Date),
      kind: 'create',
      status: 'running',
      steps: initialSteps(),
      report: Prisma.DbNull,
      startedByUserId: 'user-1',
      startedAt: expect.any(Date),
      finishedAt: null,
    });
    expect(recorder.snapshot()).toMatchObject({ ontologyId: 'ont-1', claimToken: row.claimToken });
    expect(start().row.claimToken).not.toBe(row.claimToken);
  });

  it('every write asks for the token, and gives a sign of life', async () => {
    const { row, recorder } = start();
    await recorder.stepStarted('load_graph', 1);
    await recorder.prove();
    const held = { ontologyId: 'ont-1', claimToken: row.claimToken, status: 'running' };
    expect(table.updateMany.mock.calls).toEqual([
      [{ where: held, data: expect.objectContaining({ heartbeatAt: expect.any(Date), steps: expect.any(Array) }) }],
      [{ where: held, data: { heartbeatAt: expect.any(Date) } }],
    ]);
  });

  it('a database that is down fails nothing, and only the error class is logged', async () => {
    table.updateMany.mockRejectedValue(new TypeError('Descripción secreta'));
    const { recorder } = start();
    await recorder.stepStarted('load_graph', 1);
    await recorder.stepEnded('load_graph', 'done');
    const logged = JSON.stringify([...warn.mock.calls, ...error.mock.calls]);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(logged).toContain('TypeError');
    expect(logged).not.toContain('secreta');
  });

  describe('the end of a build', () => {
    const alongside = jest.fn(async () => 'written');
    beforeEach(() => alongside.mockClear());

    it('locks the ontology, then writes the build, then the ontology', async () => {
      const { row, recorder } = start();
      await expect(recorder.finish('failed', undefined, alongside)).resolves.toBe('written');
      expect(table.updateMany).toHaveBeenCalledWith({
        // Not the status: the first commit of a repeated write may have ended it already
        where: { ontologyId: 'ont-1', claimToken: row.claimToken },
        data: expect.objectContaining({ status: 'failed', finishedAt: expect.any(Date), claimToken: row.claimToken }),
      });
      const order = [prisma.$executeRaw, table.updateMany, alongside].map((mock) => mock.mock.invocationCallOrder[0]);
      expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    it.each<[string, () => void]>([
      ['the token is another one', () => table.updateMany.mockResolvedValue({ count: 0 })],
      ['the ontology is being deleted', () => ontologies.findUnique.mockResolvedValue({ status: 'deleting' })],
      ['the ontology is gone', () => ontologies.findUnique.mockResolvedValue(null)],
    ])('writes nothing of the ontology when %s, also not the status alone', async (_name, lose) => {
      lose();
      const { recorder } = start();
      await expect(recorder.finish('failed', undefined, alongside)).rejects.toBeInstanceOf(BuildClaimLostError);
      await expect(recorder.writeAlone(alongside)).rejects.toBeInstanceOf(BuildClaimLostError);
      expect(alongside).not.toHaveBeenCalled();
    });

    it('is written again when the first commit was not confirmed', async () => {
      const { recorder } = start();
      prisma.$transaction.mockImplementationOnce(async (work: any) => {
        await work(prisma);
        throw new Error('connection lost');
      });
      await expect(recorder.finish('failed', undefined, alongside)).resolves.toBe('written');
      expect(alongside).toHaveBeenCalledTimes(2);
    });
  });

  describe('sweepAbandoned', () => {
    const abandonedWhere = { status: 'running', OR: [{ claimToken: null }, { heartbeatAt: { lt: expect.any(Date) } }] };
    /** Where the builds of the sweep were ended. */
    const ended = () => table.updateMany.mock.calls.map(([{ where }]: any) => where.ontologyId);

    it('looks for running builds without a token, or without a sign of life for 2 minutes', async () => {
      const before = Date.now();
      await service.sweepAbandoned();
      const { where } = table.findMany.mock.calls[0][0];
      expect(where).toEqual(abandonedWhere);
      expect(where.OR[1].heartbeatAt.lt.getTime()).toBeGreaterThanOrEqual(before - CLAIM_STALE_MS);
      expect(where.OR[1].heartbeatAt.lt.getTime()).toBeLessThanOrEqual(Date.now() - CLAIM_STALE_MS);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it.each([
      ['creating', 0, 'failed', 0],
      ['failed', 2, 'failed', 2],
      ['ready', 4, 'partial', 4],
    ])('an ontology %s in step %i: the build ends %s', async (status, upTo, outcome, index) => {
      table.findMany.mockResolvedValue([{ ontologyId: 'a' }]);
      table.findFirst.mockResolvedValue({ steps: running(upTo) });
      ontologies.findUnique.mockResolvedValue({ status });
      await service.sweepAbandoned();

      const [{ where, data }] = table.updateMany.mock.calls[0];
      expect(where).toEqual({ ontologyId: 'a', ...abandonedWhere });
      expect(data).toMatchObject({ status: outcome, finishedAt: expect.any(Date), claimToken: null });
      expect(data.steps.findIndex((s: any) => s.state === 'failed' && s.errorCode === 'interrupted')).toBe(index);
      expect(ontologies.updateMany.mock.calls).toEqual(
        status === 'creating' ? [[{ where: { id: 'a' }, data: { status: 'failed', errorMessage: CREATION_INTERRUPTED_MESSAGE } }]] : [],
      );
      expect(prisma.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(table.updateMany.mock.invocationCallOrder[0]);
      expect(warn.mock.calls).toEqual([[expect.stringContaining('Ended 1 ontology builds')]]);
    });

    it.each<[string, () => void]>([
      ['it gave a sign of life since it was found', () => table.findFirst.mockResolvedValue(null)],
      ['another process was faster', () => table.updateMany.mockResolvedValue({ count: 0 })],
    ])('changes and logs nothing when %s', async (_name, change) => {
      table.findMany.mockResolvedValue([{ ontologyId: 'a' }]);
      change();
      await service.sweepAbandoned();
      expect(ontologies.updateMany).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it('leaves the builds of this process alone, until they end', async () => {
      const { recorder } = start('a');
      table.findMany.mockResolvedValue([{ ontologyId: 'a' }, { ontologyId: 'b' }]);
      await service.sweepAbandoned();
      expect(ended()).toEqual(['b']);

      recorder.close();
      await service.sweepAbandoned();
      expect(ended()).toEqual(['b', 'a', 'b']);
    });

    it('a build that lost its claim does not hide a newer one of this process', async () => {
      const { recorder: old } = start('a');
      start('a');
      old.close();
      table.findMany.mockResolvedValue([{ ontologyId: 'a' }]);
      await service.sweepAbandoned();
      expect(ended()).toEqual([]);
    });

    it('fails an ontology that is creating beside no running build for 2 minutes', async () => {
      ontologies.findMany.mockResolvedValue([{ id: 'old' }]);
      await service.sweepAbandoned();
      const where = {
        status: 'creating',
        updatedAt: { lt: expect.any(Date) },
        OR: [{ build: null }, { build: { status: { not: 'running' } } }],
      };
      expect(ontologies.findMany).toHaveBeenCalledWith({ where, select: { id: true } });
      expect(ontologies.updateMany).toHaveBeenCalledWith({
        where: { ...where, id: { in: ['old'] } },
        data: { status: 'failed', errorMessage: CREATION_INTERRUPTED_MESSAGE },
      });
      expect(JSON.stringify(warn.mock.calls)).toContain('old');
    });

    it('never throws, and runs one at a time', async () => {
      table.findMany.mockRejectedValueOnce(new Error('secreta'));
      await expect(service.sweepAbandoned()).resolves.toBeUndefined();
      expect(JSON.stringify(error.mock.calls)).not.toContain('secreta');

      await Promise.all([service.sweepAbandoned(), service.sweepAbandoned()]);
      expect(table.findMany).toHaveBeenCalledTimes(2);
    });
  });

  describe('lifecycle', () => {
    it('sweeps at start-up and every 30 s, until it closes', async () => {
      jest.useFakeTimers();
      service = new OntologyBuildService(prisma, { httpAdapter: {} } as any);
      service.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(2 * ABANDONED_CHECK_INTERVAL_MS);
      expect(table.findMany).toHaveBeenCalledTimes(3);
      await service.onModuleDestroy();
      await jest.advanceTimersByTimeAsync(2 * ABANDONED_CHECK_INTERVAL_MS);
      expect(table.findMany).toHaveBeenCalledTimes(3);
    });

    it('sweeps nothing in a maintenance command, which has no HTTP adapter', () => {
      service = new OntologyBuildService(prisma, { httpAdapter: undefined } as any);
      service.onApplicationBootstrap();
      expect(table.findMany).not.toHaveBeenCalled();
    });

    it('gives back the builds it runs, and no other', async () => {
      const [a, b] = [start('a'), start('b')];
      await b.recorder.finish('failed');
      table.updateMany.mockClear();
      await service.onModuleDestroy();
      expect(table.updateMany.mock.calls).toEqual([
        [{ where: { status: 'running', OR: [{ ontologyId: 'a', claimToken: a.row.claimToken }] }, data: { claimToken: null } }],
      ]);
      a.recorder.close();
    });

    it('a release that fails is logged by its error class', async () => {
      const { recorder } = start();
      table.updateMany.mockRejectedValue(new TypeError('secreta'));
      await expect(service.onModuleDestroy()).resolves.toBeUndefined();
      expect(JSON.stringify(warn.mock.calls)).toContain('TypeError');
      expect(JSON.stringify(warn.mock.calls)).not.toContain('secreta');
      recorder.close();
    });
  });
});
