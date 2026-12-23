/** OD.13 (#581): a check-up requested after a change. */
import { ConflictException, Logger } from '@nestjs/common';
import { DoctorTriggerService, TRIGGER_DEBOUNCE_MS } from '../doctor-trigger.service';
import { createDoctorStore, createFakeRuns } from './fake-doctor-store';

const USER = '00000000-0000-4000-8000-000000000001';

function setup(host?: any) {
  const store = createDoctorStore();
  const runs = createFakeRuns(store);
  const service = new DoctorTriggerService(store.prisma as never, store.systemSettings as never, runs as never, store.clock, host);
  const later = (ms: number) => {
    store.time.now = new Date(store.time.now.getTime() + ms);
  };
  return { store, runs, service, later };
}

describe('DoctorTriggerService', () => {
  let warnings: string[];
  beforeEach(() => {
    warnings = [];
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(((message: unknown) => void warnings.push(String(message))) as never);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each(['rebuild', 'model_change'] as const)('starts a quick run with trigger %s for the person who made the change', async (trigger) => {
    const { store, service } = setup();
    const id = store.addOntology();
    expect(await service.requestCheckup(id, trigger, USER)).toEqual(expect.any(String));
    expect(store.started).toEqual([{ ontologyId: id, tier: 'quick', trigger, userId: USER }]);
    expect(store.locks).toEqual([`ontology_doctor:${id}`]);
  });

  it('drops a second request inside 5 minutes, and takes one after', async () => {
    const { store, service, later } = setup();
    const id = store.addOntology();
    await service.requestCheckup(id, 'rebuild');
    store.runs[0].status = 'completed';
    later(TRIGGER_DEBOUNCE_MS - 1);
    expect(await service.requestCheckup(id, 'model_change')).toBeNull();
    later(1);
    expect(await service.requestCheckup(id, 'model_change')).toEqual(expect.any(String));
    expect(TRIGGER_DEBOUNCE_MS).toBe(5 * 60_000);
    expect(store.started).toHaveLength(2);
  });

  it('a recent manual or scheduled run that has ended does not hold a request back', async () => {
    const { store, service } = setup();
    const id = store.addOntology();
    store.addRun(id, { trigger: 'manual' });
    store.addRun(id, { trigger: 'schedule' });
    expect(await service.requestCheckup(id, 'rebuild')).toEqual(expect.any(String));
  });

  it('two requests at once are one', async () => {
    const { store, service } = setup();
    const id = store.addOntology();
    const [first, second] = await Promise.all([service.requestCheckup(id, 'rebuild'), service.requestCheckup(id, 'model_change')]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    expect(store.started).toHaveLength(1);
  });

  it.each(['queued', 'running'] as const)('drops a request while a run is %s', async (status) => {
    const { store, service } = setup();
    const id = store.addOntology();
    store.addRun(id, { trigger: 'manual', status, createdAt: new Date('2026-12-22T00:00:00.000Z') });
    expect(await service.requestCheckup(id, 'rebuild')).toBeNull();
    expect(store.started).toEqual([]);
  });

  it('starts nothing while the Doctor or the switch is off, or for a benchmark ontology', async () => {
    const { store, service } = setup();
    const off = store.addOntology({ switches: { onChangeEnabled: false } });
    const builtIn = store.addOntology({ benchmark: 'builtIn' });
    const generated = store.addOntology({ benchmark: 'generated' });
    for (const id of [off, builtIn, generated, 'unknown']) expect(await service.requestCheckup(id, 'rebuild')).toBeNull();

    const on = store.addOntology();
    store.settings.enabled = false;
    expect(await service.requestCheckup(on, 'rebuild')).toBeNull();
    expect(store.started).toEqual([]);
  });

  it('the schedule switches do not stop a check after a change', async () => {
    const { store, service } = setup();
    store.settings.schedule.enabled = false;
    const id = store.addOntology({ switches: { quickEnabled: false } });
    expect(await service.requestCheckup(id, 'rebuild')).toEqual(expect.any(String));
  });

  it('never rejects: a failure is logged with ids only and the next request works', async () => {
    const { store, runs, service } = setup();
    const id = store.addOntology();
    runs.startRun.mockRejectedValueOnce(new Error('SECRET database text'));
    await expect(service.requestCheckup(id, 'rebuild')).resolves.toBeNull();
    store.systemSettings.getSettings.mockRejectedValueOnce(new Error('SECRET'));
    await expect(service.requestCheckup(id, 'rebuild')).resolves.toBeNull();
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain(id);
    expect(warnings.join()).not.toContain('SECRET');
    await expect(service.requestCheckup(id, 'rebuild')).resolves.toEqual(expect.any(String));
  });

  it('a conflict (a run got there first) is silent', async () => {
    const { store, runs, service } = setup();
    const id = store.addOntology();
    runs.startRun.mockRejectedValueOnce(new ConflictException({ code: 'ONTOLOGY_BUILDING' }));
    await expect(service.requestCheckup(id, 'rebuild')).resolves.toBeNull();
    expect(warnings).toEqual([]);
  });

  it('starts nothing in a maintenance command or once the module is closing', async () => {
    const command = setup({});
    expect(await command.service.requestCheckup(command.store.addOntology(), 'rebuild')).toBeNull();
    const closing = setup();
    closing.service.onModuleDestroy();
    expect(await closing.service.requestCheckup(closing.store.addOntology(), 'rebuild')).toBeNull();
    expect([...command.store.started, ...closing.store.started]).toEqual([]);
  });

  it('a rebuild event checks the rebuilt ontology', async () => {
    const { store, service } = setup();
    const id = store.addOntology();
    await service.onOntologyRebuilt({ ontologyId: id, userId: USER });
    expect(store.started).toEqual([{ ontologyId: id, tier: 'quick', trigger: 'rebuild', userId: USER }]);
  });

  it('a model change checks every ontology built on the model, one after the other', async () => {
    const { store, runs, service } = setup();
    const first = store.addOntology();
    store.addOntology({ semanticModelId: 'another-model' });
    const second = store.addOntology();
    runs.hold = true;
    const done = service.onModelChanged({ semanticModelId: 'model-1', userId: null });
    await new Promise((resolve) => setImmediate(resolve));
    expect(store.started.map((s) => s.ontologyId)).toEqual([first]);
    runs.finish();
    await new Promise((resolve) => setImmediate(resolve));
    runs.finish();
    await done;
    expect(store.started).toEqual([
      { ontologyId: first, tier: 'quick', trigger: 'model_change', userId: null },
      { ontologyId: second, tier: 'quick', trigger: 'model_change', userId: null },
    ]);
    expect(runs.mostInFlight).toBe(1);
  });

  describe('a rebuild (#614)', () => {
    const tick = () => new Promise((resolve) => setImmediate(resolve));
    const rebuilt = (service: DoctorTriggerService, ontologyId: string) => service.onOntologyRebuilt({ ontologyId, userId: USER });
    const rebuildRun = (ontologyId: string) => ({ ontologyId, tier: 'quick', trigger: 'rebuild', userId: USER });

    it('starts after a recent check-up after a model change', async () => {
      const { store, service, later } = setup();
      const id = store.addOntology();
      store.addRun(id, { trigger: 'model_change' });
      later(1000);
      await rebuilt(service, id);
      expect(store.started).toEqual([rebuildRun(id)]);
    });

    it('is held back by a recent check-up after a rebuild, until the debounce time is over', async () => {
      const { store, service, later } = setup();
      const id = store.addOntology();
      store.addRun(id, { trigger: 'rebuild' });
      later(TRIGGER_DEBOUNCE_MS - 1);
      await rebuilt(service, id);
      expect(store.started).toEqual([]);
      later(1);
      await rebuilt(service, id);
      expect(store.started).toEqual([rebuildRun(id)]);
    });

    it.each(['model_change', 'rebuild'] as const)('a model change is held back by a recent %s run', async (trigger) => {
      const { store, service } = setup();
      const id = store.addOntology();
      store.addRun(id, { trigger });
      expect(await service.requestCheckup(id, 'model_change')).toBeNull();
      expect(store.started).toEqual([]);
    });

    it('waits for a live run and tries once more when it ends; two waiting rebuilds give one run', async () => {
      const { store, runs, service } = setup();
      const id = store.addOntology();
      const live = store.addRun(id, { trigger: 'model_change', status: 'running' });
      runs.hold = true;
      const first = rebuilt(service, id);
      await tick();
      const second = rebuilt(service, id);
      await tick();
      expect(store.started).toEqual([]);
      runs.finish();
      await Promise.all([first, second]);
      expect(store.started).toEqual([rebuildRun(id)]);
      expect(runs.waitForIdle.mock.calls).toEqual([[live.id]]);
    });

    it('decides after the request of an edit made at the same moment', async () => {
      const { store, service } = setup();
      const id = store.addOntology();
      await Promise.all([service.requestCheckup(id, 'model_change', USER), rebuilt(service, id)]);
      expect(store.started.map((s) => s.trigger)).toEqual(['model_change', 'rebuild']);
    });

    it('is dropped when another process holds the live run', async () => {
      const { store, runs, service } = setup();
      const id = store.addOntology();
      store.addRun(id, { trigger: 'manual', status: 'running' });
      // A run of another process: there is nothing to wait for, and it is still live
      runs.waitForIdle.mockResolvedValue(undefined);
      await rebuilt(service, id);
      expect(store.started).toEqual([]);
      expect(runs.waitForIdle).toHaveBeenCalledTimes(1);
    });

    it('starts nothing when the module closes while it waits', async () => {
      const { store, runs, service } = setup();
      const id = store.addOntology();
      store.addRun(id, { trigger: 'manual', status: 'running' });
      runs.hold = true;
      const done = rebuilt(service, id);
      await tick();
      service.onModuleDestroy();
      runs.finish();
      await done;
      expect(store.started).toEqual([]);
    });
  });

  it('a model change never rejects', async () => {
    const { store, service } = setup();
    store.prisma.ontology.findMany.mockRejectedValueOnce(new Error('SECRET'));
    await expect(service.onModelChanged({ semanticModelId: 'model-1', userId: USER })).resolves.toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining('model-1')]);
    expect(warnings.join()).not.toContain('SECRET');
  });
});
