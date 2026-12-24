import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { initialSteps } from '../build-steps';
import { OntologyBuildService } from '../ontology-build.service';

const running = (upTo: number) =>
  initialSteps().map((s, i) => ({ ...s, state: i < upTo ? 'done' : i === upTo ? 'running' : 'waiting' }));

describe('OntologyBuildService', () => {
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;
  let table: any;
  let service: OntologyBuildService;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    table = {
      upsert: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };
    service = new OntologyBuildService({ ontologyBuild: table } as any);
  });
  afterEach(() => jest.restoreAllMocks());

  it('start replaces the row of the previous build', async () => {
    await service.start('ont-1', 'create', 'user-1');
    const data = {
      kind: 'create',
      status: 'running',
      steps: initialSteps(),
      report: Prisma.DbNull,
      startedByUserId: 'user-1',
      startedAt: expect.any(Date),
      finishedAt: null,
    };
    expect(table.upsert).toHaveBeenCalledWith({
      where: { ontologyId: 'ont-1' },
      create: { ontologyId: 'ont-1', ...data },
      update: data,
    });
    expect(table.findUnique).not.toHaveBeenCalled();
  });

  it('start of a retry keeps the steps that are done', async () => {
    const steps = initialSteps();
    Object.assign(steps[0], { state: 'done', done: 9, total: 9 });
    Object.assign(steps[1], { state: 'failed', errorCode: 'embedding_failed' });
    table.findUnique.mockResolvedValue({ steps });
    const recorder = await service.start('ont-1', 'retry', undefined);
    expect(recorder.snapshot().steps.map((s) => s.state)).toEqual(['done', 'waiting', 'waiting', 'waiting', 'waiting']);
    expect(table.upsert.mock.calls[0][0].update.startedByUserId).toBeNull();
  });

  it('a database that is down fails nothing, and only the error class is logged', async () => {
    const down = new TypeError('Descripción secreta');
    table.upsert.mockRejectedValue(down);
    table.findUnique.mockRejectedValue(down);
    const recorder = await service.start('ont-1', 'retry', 'user-1');
    await recorder.stepStarted('load_graph', 1);
    await recorder.stepEnded('load_graph', 'done');
    const logged = JSON.stringify([...warn.mock.calls, ...error.mock.calls]);
    expect(warn).toHaveBeenCalledTimes(4);
    expect(logged).toContain('TypeError');
    expect(logged).not.toContain('secreta');
  });

  describe('sweepInterrupted', () => {
    const row = (ontologyId: string, status: string, upTo = 1) => ({ ontologyId, steps: running(upTo), ontology: { status } });

    it('ends a running build by the status of its ontology', async () => {
      table.findMany.mockResolvedValue([row('a', 'failed', 0), row('b', 'ready', 4), row('c', 'creating', 2)]);
      await service.sweepInterrupted();
      const written = table.updateMany.mock.calls.map(([{ where, data }]: any) => [
        where,
        data.status,
        data.steps.findIndex((s: any) => s.state === 'failed' && s.errorCode === 'interrupted'),
      ]);
      expect(written).toEqual([
        [{ ontologyId: 'a', status: 'running' }, 'failed', 0],
        [{ ontologyId: 'b', status: 'running' }, 'partial', 4],
        [{ ontologyId: 'c', status: 'running' }, 'failed', 2],
      ]);
      expect(table.updateMany.mock.calls[0][0].data.finishedAt).toBeInstanceOf(Date);
    });

    it('leaves the builds of this process alone, until they end', async () => {
      const recorder = await service.start('a', 'rebuild', 'user-1');
      table.findMany.mockResolvedValue([row('a', 'creating'), row('b', 'creating')]);
      await service.sweepInterrupted(new Set(['b']));
      expect(table.updateMany).not.toHaveBeenCalled();

      await recorder.finish('failed');
      await service.sweepInterrupted(new Set(['b']));
      expect(table.updateMany).toHaveBeenCalledTimes(1);
    });

    it('never throws', async () => {
      table.findMany.mockRejectedValue(new Error('secreta'));
      await expect(service.sweepInterrupted()).resolves.toBeUndefined();
      expect(JSON.stringify(error.mock.calls)).not.toContain('secreta');
    });
  });
});
