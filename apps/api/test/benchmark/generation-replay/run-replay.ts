/**
 * Runs the whole semantic model generation graph (SMQ.10, #318) on the
 * built-in fixture suite with a given chat model (the replay of recorded
 * answers, or a recording wrapper around a real model) and returns what the
 * run persisted: the model, its element rows (SMQ.5) and the run report
 * (SMQ.2). The warehouse is `fixture-warehouse.ts`. No connection row, no
 * Prisma: persistence is captured in memory.
 */
import { changeHistoryTables } from '../../helpers/change-history-tables';
import { selectionOfLegacyBody } from '../../../src/semantic-models/sources/run-selection';
import { runScope } from '../../../src/semantic-models/sources/run-sources';
import { NO_PROGRESS } from '../../../src/semantic-models/agent/run-progress';
import { buildAgentGraph } from '../../../src/semantic-models/agent/graph';
import { FIXTURE_SCHEMA, TABLE_ORDER } from '../../../src/benchmarks/packs/knecta-fixture/data';
import type { FixtureDiscovery } from './fixture-warehouse';

export interface ReplayResult {
  status: string;
  model: any;
  elements: Array<{ kind: string; key: string; inModel: boolean; reasonCode: string | null; checkStatus: string }>;
  report: any;
  errorMessage: string | null;
}

function capturePrisma() {
  const self: any = {
    created: null as any,
    runUpdates: [] as any[],
    elements: [] as any[],
    dataConnection: { findMany: async ({ where }: any) => where.id.in.map((id: string) => ({ id, name: 'Shop' })) },
    semanticModel: {
      create: async (args: any) => (self.created = { id: 'replay-model', ...args.data }),
      findUnique: async () => self.created && { model: self.created.model, modelVersion: 1 },
    },
    semanticModelContextPart: { findMany: async () => [] },
    ...changeHistoryTables(),
    semanticModelRun: {
      update: async (args: any) => {
        self.runUpdates.push(args.data);
        return {};
      },
      findUnique: async () => ({ report: null }),
    },
    $transaction: async (fn: (tx: any) => unknown) => fn(self),
    semanticModelElement: {
      findMany: async () => [],
      createMany: async ({ data }: any) => {
        self.elements.push(...data);
        return { count: data.length };
      },
    },
  };
  return self;
}

/** The part of the graph state that says what a run reads: tables of the fixture database. */
export function fixtureScope(connectionId: string, selectedTables: string[]) {
  const source = { key: 'fixture', connectionId, databaseName: 'fixture', dbType: null };
  const selection = selectionOfLegacyBody({ connectionId, databaseName: 'fixture', selectedTables });
  return { ...runScope(selection, [], [source]), selectedTables };
}

export async function runReplay(llm: unknown, discovery: FixtureDiscovery): Promise<ReplayResult> {
  const prisma = capturePrisma();
  const tables = TABLE_ORDER.map((t) => `${FIXTURE_SCHEMA}.${t}`);
  const graph = buildAgentGraph(
    llm as any,
    discovery as any,
    prisma as any,
    NO_PROGRESS,
    'replay-run',
    () => undefined,
  );
  await graph.invoke({
    ...fixtureScope('replay-connection', tables),
    userId: 'replay-user',
    runId: 'replay-run',
    modelName: 'knecta_fixture_generated',
  });
  const last = prisma.runUpdates.at(-1) ?? {};
  return {
    status: last.status ?? 'unknown',
    model: prisma.created?.model ?? null,
    elements: prisma.elements,
    report: last.report ?? null,
    errorMessage: last.errorMessage ?? null,
  };
}
