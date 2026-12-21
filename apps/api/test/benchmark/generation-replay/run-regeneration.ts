/**
 * SMQ.16 (#324): run a regeneration (part of an existing model) through the
 * whole generation graph on the fixture suite with recorded model answers,
 * against any Prisma-shaped store (the in-memory fake of the element tests,
 * or a real PostgreSQL). No model key; no paid call.
 */
import { buildAgentGraph } from '../../../src/semantic-models/agent/graph';
import { FIXTURE_SCHEMA } from '../../../src/benchmarks/packs/knecta-fixture/data';
import { inlineKnectaDocument } from '../../../src/semantic-models/agent/osi/knecta-extensions';
import type { MergeRow, RegenerationContext, RegenerationPlan } from '../../../src/semantic-models/regeneration/regeneration-types';
import type { FixtureDiscovery } from './fixture-warehouse';

export const REPLAY_CONNECTION = 'replay-connection';

/** The context the stream route builds (`SemanticModelRegenerationService.loadContext`), read from the store. */
export async function regenerationContext(prisma: any, semanticModelId: string, plan: RegenerationPlan): Promise<RegenerationContext> {
  const model = await prisma.semanticModel.findUnique({ where: { id: semanticModelId }, select: { id: true, model: true } });
  const rows = await prisma.semanticModelElement.findMany({
    where: { semanticModelId },
    select: { id: true, kind: true, key: true, origin: true, reviewStatus: true, editedByUser: true, inModel: true },
  });
  return { ...plan, semanticModelId, base: inlineKnectaDocument(model.model) as Record<string, unknown>, baseRows: rows as MergeRow[] };
}

export async function runRegeneration(opts: {
  llm: unknown;
  discovery: FixtureDiscovery;
  prisma: any;
  context: RegenerationContext;
  runId: string;
  userId: string;
  connectionId?: string;
}) {
  const service = { updateRunProgress: async () => undefined };
  const connectionId = opts.connectionId ?? REPLAY_CONNECTION;
  const graph = buildAgentGraph(
    opts.llm as any,
    opts.discovery as any,
    opts.prisma,
    service as any,
    connectionId,
    opts.userId,
    'fixture',
    [FIXTURE_SCHEMA],
    opts.context.tables,
    opts.runId,
    () => undefined,
  );
  return graph.invoke({
    connectionId,
    userId: opts.userId,
    databaseName: 'fixture',
    selectedSchemas: [FIXTURE_SCHEMA],
    selectedTables: opts.context.tables,
    runId: opts.runId,
    modelName: 'knecta_fixture_generated',
    semanticModelId: opts.context.semanticModelId,
    regeneration: opts.context,
  });
}
