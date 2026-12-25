/** OD.13 (#581): the schedule task, with an injected clock. */
import { ConflictException, Logger } from '@nestjs/common';
import { DoctorRunService } from '../doctor-run.service';
import { DoctorScheduleTask, MAX_SCHEDULED_AT_ONCE } from '../doctor-schedule.task';
import { createDoctorStore, createFakeRuns } from './fake-doctor-store';

function setup(opts: { now?: string; host?: any } = {}) {
  const store = createDoctorStore(opts.now);
  const runs = createFakeRuns(store);
  const task = new DoctorScheduleTask(store.prisma as never, store.systemSettings as never, runs as never, store.clock, opts.host);
  const startedIds = () => store.started.map((s) => s.ontologyId);
  return { store, runs, task, startedIds };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('DoctorScheduleTask', () => {
  let warnings: string[];
  beforeEach(() => {
    warnings = [];
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    for (const level of ['warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(((message: unknown) => void warnings.push(String(message))) as never);
    }
  });
  afterEach(() => jest.restoreAllMocks());

  it('starts a due quick check-up as a scheduled run of nobody, under the lock of the ontology', async () => {
    const { store, task } = setup();
    const id = store.addOntology();
    expect(await task.tick()).toEqual({ status: 'done', started: 1 });
    expect(store.started).toEqual([{ ontologyId: id, tier: 'quick', trigger: 'schedule', userId: null }]);
    expect(store.locks).toEqual([`ontology_doctor:${id}`]);
  });

  it('two ticks in the same slot start one run', async () => {
    const { store, task } = setup();
    store.addOntology();
    await task.tick();
    store.time.now = new Date('2026-12-23T07:15:00.000Z');
    expect(await task.tick()).toEqual({ status: 'done', started: 0 });
    expect(store.started).toHaveLength(1);
  });

  it('a run made since the slot, or a live one, is not due; the next slot is', async () => {
    const { store, task, startedIds } = setup();
    const done = store.addOntology();
    const live = store.addOntology();
    const old = store.addOntology();
    store.addRun(done, { trigger: 'manual', createdAt: new Date('2026-12-23T06:30:00.000Z') });
    store.addRun(live, { status: 'running', createdAt: new Date('2026-12-23T06:30:00.000Z') });
    store.addRun(old, { createdAt: new Date('2026-12-23T05:59:00.000Z') });
    await task.tick();
    expect(startedIds()).toEqual([old]);
  });

  it('skips an ontology that is not ready, both kinds of benchmark ontology and one switched off', async () => {
    const { store, task, startedIds } = setup();
    store.addOntology({ status: 'creating' });
    store.addOntology({ status: 'failed' });
    store.addOntology({ benchmark: 'builtIn' });
    store.addOntology({ benchmark: 'generated' });
    store.addOntology({ switches: { quickEnabled: false } });
    const plain = store.addOntology({ switches: { emailEnabled: true } });
    await task.tick();
    expect(startedIds()).toEqual([plain]);
  });

  it.each(['doctor', 'schedule'])('does nothing while the %s is off', async (what) => {
    const { store, task } = setup();
    store.addOntology();
    if (what === 'doctor') store.settings.enabled = false;
    else store.settings.schedule.enabled = false;
    expect(await task.tick()).toEqual({ status: 'done', started: 0 });
    expect(store.prisma.ontology.findMany).not.toHaveBeenCalled();
  });

  it('runs at most two at a time and works through the rest as they end', async () => {
    const { store, runs, task } = setup();
    for (let i = 0; i < 5; i++) store.addOntology();
    runs.hold = true;
    const tick = task.tick();
    await settle();
    expect(store.started).toHaveLength(MAX_SCHEDULED_AT_ONCE);
    expect(await task.tick()).toEqual({ status: 'already_running', started: 0 });
    for (let i = 0; i < 3; i++) {
      runs.finish();
      await settle();
    }
    expect(await tick).toEqual({ status: 'done', started: 5 });
    expect(runs.mostInFlight).toBe(2);
    expect(new Set(store.started.map((s) => s.ontologyId)).size).toBe(5);
  });

  it('retries a failed run once, at a later tick, and no more', async () => {
    const { store, runs, task } = setup();
    store.addOntology();
    runs.outcome = 'failed';
    expect(await task.tick()).toEqual({ status: 'done', started: 1 });
    expect(await task.tick()).toEqual({ status: 'done', started: 1 });
    expect(await task.tick()).toEqual({ status: 'done', started: 0 });
    expect(store.started).toHaveLength(2);

    store.time.now = new Date('2026-12-24T06:00:00.000Z');
    expect(await task.tick()).toEqual({ status: 'done', started: 1 });
  });

  it('does not start a cancelled scheduled run again in its slot', async () => {
    const { store, runs, task } = setup();
    store.addOntology();
    runs.outcome = 'cancelled';
    await task.tick();
    expect(await task.tick()).toEqual({ status: 'done', started: 0 });
  });

  it('starts a due full examination as a scheduled run of nobody, once in its week', async () => {
    const { store, task } = setup();
    const id = store.addOntology({ switches: { quickEnabled: false, fullEnabled: true } });
    expect(await task.tick()).toEqual({ status: 'done', started: 1 });
    expect(store.started).toEqual([{ ontologyId: id, tier: 'full', trigger: 'schedule', userId: null }]);
    store.time.now = new Date('2026-12-27T01:45:00.000Z');
    expect(await task.tick()).toEqual({ status: 'done', started: 0 });
    store.time.now = new Date('2026-12-27T02:00:00.000Z');
    expect(await task.tick()).toEqual({ status: 'done', started: 1 });
    expect(store.started.map((s) => s.tier)).toEqual(['full', 'full']);
  });

  it('starts quick before full when both are due', async () => {
    const { store, task } = setup();
    const id = store.addOntology({ switches: { fullEnabled: true } });
    await task.tick();
    await task.tick();
    expect(store.started.map((s) => `${s.tier}:${s.ontologyId}`)).toEqual([`quick:${id}`, `full:${id}`]);
  });

  it('does not start a run another process made between the look and the lock', async () => {
    const { store, task } = setup();
    const id = store.addOntology();
    store.prisma.$transaction.mockImplementationOnce(async (fn) => {
      store.addRun(id, { status: 'running' });
      return fn({ $executeRaw: async () => 1 });
    });
    expect(await task.tick()).toEqual({ status: 'done', started: 0 });
    expect(store.started).toEqual([]);
  });

  it('a start that fails is logged with ids and does not stop the others or the next tick', async () => {
    const { store, runs, task, startedIds } = setup();
    const first = store.addOntology();
    const second = store.addOntology();
    runs.startRun.mockRejectedValueOnce(new Error('SECRET database text'));
    expect(await task.tick()).toEqual({ status: 'done', started: 1 });
    expect(startedIds()).toEqual([second]);
    expect(warnings).toEqual([expect.stringContaining(first)]);
    expect(warnings.join()).not.toContain('SECRET');

    expect(await task.tick()).toEqual({ status: 'done', started: 1 });
    expect(startedIds()).toEqual([second, first]);
  });

  it('a conflict (another run got there first) is not logged', async () => {
    const { store, runs, task } = setup();
    store.addOntology();
    runs.startRun.mockRejectedValueOnce(new ConflictException({ code: 'DOCTOR_RUNNING' }));
    expect(await task.tick()).toEqual({ status: 'done', started: 0 });
    expect(warnings).toEqual([]);
  });

  it('a tick that cannot read never throws and the next one works', async () => {
    const { store, task } = setup();
    store.addOntology();
    store.systemSettings.getSettings.mockRejectedValueOnce(new Error('SECRET'));
    store.systemSettings.getSettings.mockRejectedValueOnce(new Error('SECRET'));
    await expect(task.tick()).resolves.toEqual({ status: 'failed', started: 0 });
    expect(warnings.join()).not.toContain('SECRET');
    await expect(task.tick()).resolves.toEqual({ status: 'done', started: 1 });
  });

  it('starts nothing more once the module is closing', async () => {
    const { store, runs, task } = setup();
    for (let i = 0; i < 4; i++) store.addOntology();
    runs.hold = true;
    const tick = task.tick();
    await settle();
    task.onModuleDestroy();
    runs.finish();
    expect(await tick).toEqual({ status: 'done', started: 2 });
  });

  it('the cron does nothing in a maintenance command, which has no server', async () => {
    const command = setup({ host: {} });
    command.store.addOntology();
    await command.task.handleCron();
    expect(command.store.started).toEqual([]);

    const api = setup({ host: { httpAdapter: {} } });
    api.store.addOntology();
    await api.task.handleCron();
    expect(api.store.started).toHaveLength(1);
  });
});

describe('the start-up sweep of interrupted runs', () => {
  const sweep = async (host?: any) => {
    const { prisma } = createDoctorStore();
    const stale = { id: 'run-1', tier: 'quick', createdAt: new Date(0), heartbeatAt: new Date(0), progress: null };
    prisma.ontologyDoctorRun.findMany.mockResolvedValue([stale] as never);
    const settings = { getSettings: async () => ({ ontologyDoctor: { quick: { timeoutSeconds: 120 } } }) };
    const service = new DoctorRunService(prisma as never, settings as never, {} as never, host);
    service.onApplicationBootstrap();
    await new Promise((resolve) => setImmediate(resolve));
    await service.onModuleDestroy();
    return prisma.ontologyDoctorRun.updateMany;
  };

  it('ends live runs when the API starts', async () => {
    expect(await sweep({ httpAdapter: {} })).toHaveBeenCalledTimes(1);
  });

  it('touches nothing in a maintenance command: the API may be running beside it', async () => {
    expect(await sweep({})).not.toHaveBeenCalled();
  });
});
