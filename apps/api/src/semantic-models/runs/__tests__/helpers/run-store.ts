/** Rows of `semantic_model_runs` in memory, and an agent whose graph does what the test says. */
import { Prisma } from '@prisma/client';
import { SemanticModelsService } from '../../../semantic-models.service';
import { NO_PROGRESS, type RunProgress } from '../../../agent/run-progress';
import { SemanticRunJobs, type NewRun } from '../../semantic-run-jobs.service';

const matches = (row: any, where: any): boolean =>
  Object.entries(where ?? {}).every(([key, want]: [string, any]) => {
    if (key === 'AND') return want.every((part: any) => matches(row, part));
    if (want && typeof want === 'object' && 'in' in want) return want.in.includes(row[key]);
    return want === undefined || (row[key] ?? null) === want;
  });

export function runStore() {
  const rows: any[] = [];
  const audits: any[] = [];
  const prisma: any = {
    semanticModelRun: {
      create: jest.fn(async ({ data }: any) => {
        const row = { semanticModelId: null, report: null, completedAt: null, createdAt: new Date(), updatedAt: new Date(), ...data };
        rows.push({ id: `run-${rows.length + 1}`, ...row });
        return { ...rows.at(-1) };
      }),
      findUnique: jest.fn(async ({ where }: any) => ({ ...rows.find((r) => r.id === where.id) })),
      findMany: jest.fn(async ({ where }: any) => rows.filter((r) => matches(r, where)).map((r) => ({ ...r }))),
      update: jest.fn(async ({ where, data }: any) => {
        const row = rows.find((r) => matches(r, where));
        if (!row) throw new Prisma.PrismaClientKnownRequestError('No record found', { code: 'P2025', clientVersion: 'test' });
        return { ...Object.assign(row, data) };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const found = rows.filter((r) => matches(r, where));
        for (const row of found) Object.assign(row, Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)));
        return { count: found.length };
      }),
    },
    auditEvent: { create: jest.fn(async ({ data }: any) => void audits.push(data)) },
    $executeRaw: jest.fn(async () => 1),
    $transaction: jest.fn(async (fn: (tx: any) => unknown) => fn(prisma)),
  };
  return { prisma, rows, audits };
}

export interface AgentCall {
  progress: RunProgress;
  emit: (event: object) => void;
  callbacks: any[];
  signal: AbortSignal;
  row: any;
}

/** One started run whose graph is `work`. */
export async function startedRun(work: (call: AgentCall) => Promise<unknown>, data: Partial<NewRun['data']> = {}, options: Pick<NewRun, 'partOfJob'> = {}) {
  const store = runStore();
  let progress = NO_PROGRESS;
  let emit: (event: object) => void = () => undefined;
  const agent = {
    createAgentGraph: jest.fn(async (...args: any[]) => {
      progress = args[3];
      emit = args[4];
      return {
        initialState: {},
        graph: {
          invoke: (_state: unknown, { callbacks, signal }: any) => work({ progress, emit, callbacks, signal, row: store.rows[0] }),
        },
      };
    }),
    describeLlm: jest.fn(async () => ({ provider: 'anthropic', model: 'claude-sonnet-5-5' })),
    assertLlmConfigured: jest.fn(async () => undefined),
  };
  const jobs = new SemanticRunJobs(store.prisma, agent as any);
  const service = new SemanticModelsService(store.prisma, undefined, undefined, undefined, jobs);
  const started = await jobs.start({
    ...options,
    userId: 'u1',
    severalConnections: false,
    auditMeta: {},
    data: { name: 'n', connectionId: 'c', databaseName: 'db', selectedSchemas: ['s'], selectedTables: ['s.t', 's.t2'], ...data } as NewRun['data'],
  });
  return { ...store, jobs, service, agent, row: store.rows[0], ...started };
}
