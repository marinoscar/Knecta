/**
 * In-memory stand-in for what the schedule and the triggers (OD.13) read and
 * start: ontologies, their switches, their runs and the system settings (not a spec).
 */
import { randomUUID } from 'crypto';
import { DEFAULT_ONTOLOGY_DOCTOR_SETTINGS, type OntologyDoctorSettings } from '../../../common/schemas/settings.schema';
import type { DoctorScheduleSwitches } from '../dto/doctor.dto';
import type { StartDoctorRunInput } from '../doctor-run.service';
import type { DoctorRunStatus, DoctorTrigger } from '../doctor-run.types';
import type { DoctorTier } from '../doctor.types';

export interface FakeOntology {
  id: string;
  semanticModelId: string;
  status: string;
  /** Built-in or generated ontology of a benchmark suite. */
  benchmark?: 'builtIn' | 'generated';
  switches?: Partial<DoctorScheduleSwitches>;
}

export interface FakeRun {
  id: string;
  ontologyId: string;
  tier: DoctorTier;
  trigger: DoctorTrigger;
  status: DoctorRunStatus;
  createdAt: Date;
}

const DEFAULTS: DoctorScheduleSwitches = { quickEnabled: true, fullEnabled: false, onChangeEnabled: true, emailEnabled: false };

export function createDoctorStore(now = '2026-12-23T07:00:00.000Z') {
  const ontologies: FakeOntology[] = [];
  const runs: FakeRun[] = [];
  const time = { now: new Date(now) };
  const settings: OntologyDoctorSettings = JSON.parse(JSON.stringify(DEFAULT_ONTOLOGY_DOCTOR_SETTINGS));
  const locks: string[] = [];
  const started: (StartDoctorRunInput & { ontologyId: string })[] = [];

  const addOntology = (over: Partial<FakeOntology> = {}): string => {
    const ontology: FakeOntology = { id: `ontology-${ontologies.length + 1}`, semanticModelId: 'model-1', status: 'ready', ...over };
    ontologies.push(ontology);
    return ontology.id;
  };
  const addRun = (ontologyId: string, over: Partial<FakeRun> = {}): FakeRun => {
    const run: FakeRun = { id: randomUUID(), ontologyId, tier: 'quick', trigger: 'schedule', status: 'completed', createdAt: time.now, ...over };
    runs.push(run);
    return run;
  };

  const isMatch = (value: unknown, condition: any): boolean => {
    if (condition === undefined) return true;
    if (condition && typeof condition === 'object' && !(condition instanceof Date)) {
      if ('in' in condition) return condition.in.includes(value);
      if ('gte' in condition) return (value as Date) >= condition.gte;
      if ('gt' in condition) return (value as Date) > condition.gt;
      throw new Error(`fake doctor store: unsupported condition ${JSON.stringify(condition)}`);
    }
    return value === condition;
  };
  const runMatches = (run: FakeRun, where: any): boolean =>
    Object.entries(where).every(([key, condition]) =>
      key === 'OR' ? (condition as any[]).some((w) => runMatches(run, w)) : isMatch(run[key as keyof FakeRun], condition),
    );
  const ontologyMatches = (o: FakeOntology, where: any): boolean =>
    isMatch(o.id, where.id) &&
    isMatch(o.status, where.status) &&
    isMatch(o.semanticModelId, where.semanticModelId) &&
    (!where.benchmarkSuiteInstalls || o.benchmark !== 'builtIn') &&
    (!where.benchmarkGeneratedInstalls || o.benchmark !== 'generated');
  const view = (o: FakeOntology) => ({ id: o.id, doctorSchedule: o.switches ? { ...DEFAULTS, ...o.switches } : null });

  const prisma = {
    ontology: {
      findMany: jest.fn(async ({ where }: any) => ontologies.filter((o) => ontologyMatches(o, where)).map(view)),
      findFirst: jest.fn(async ({ where }: any) => {
        const found = ontologies.find((o) => ontologyMatches(o, where));
        return found ? view(found) : null;
      }),
    },
    ontologyDoctorRun: {
      findMany: jest.fn(async ({ where }: any) => runs.filter((r) => runMatches(r, where)).map((r) => ({ ...r }))),
      findFirst: jest.fn(async ({ where }: any) => runs.find((r) => runMatches(r, where)) ?? null),
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ $executeRaw: async (_sql: TemplateStringsArray, key: string) => locks.push(key) }),
    ),
  };

  const systemSettings = { getSettings: jest.fn(async () => ({ ontologyDoctor: JSON.parse(JSON.stringify(settings)) })) };

  return { ontologies, runs, settings, time, locks, started, prisma, systemSettings, addOntology, addRun, clock: () => time.now };
}

export type DoctorStore = ReturnType<typeof createDoctorStore>;

/**
 * The run engine as the schedule and the triggers see it: a start records a
 * live run; it ends with `outcome` when somebody waits for it (at once), or
 * when the test calls `finish` with `hold` set.
 */
export function createFakeRuns(store: DoctorStore) {
  const held = new Map<string, () => void>();
  const api = {
    hold: false,
    outcome: 'completed' as DoctorRunStatus,
    inFlight: 0,
    mostInFlight: 0,
    startRun: jest.fn(async (ontologyId: string, input: StartDoctorRunInput) => {
      store.started.push({ ontologyId, ...input });
      const run = store.addRun(ontologyId, { tier: input.tier, trigger: input.trigger, status: 'running' });
      api.inFlight += 1;
      api.mostInFlight = Math.max(api.mostInFlight, api.inFlight);
      return { runId: run.id, status: 'queued' as const };
    }),
    waitForIdle: jest.fn(async (runId: string) => {
      if (api.hold) await new Promise<void>((resolve) => held.set(runId, resolve));
      const run = store.runs.find((r) => r.id === runId)!;
      run.status = api.outcome;
      api.inFlight -= 1;
    }),
    /** Ends the held runs. */
    finish: () => {
      for (const resolve of held.values()) resolve();
      held.clear();
    },
  };
  return api;
}
