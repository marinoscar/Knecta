/**
 * The join path check of the two-source suite (#649): the product resolver
 * over the suite's graph, with the review state of its relationships.
 */
import { JoinPathResolverService } from '../../../ontologies/join-paths/join-path-resolver.service';
import { unchangedGraphs } from '../../../ontologies/join-paths/fake-graph-versions.fixture';
import { statedSourceKey } from '../../../semantic-models/sources/dataset-source';
import { KNECTA_FIXTURE_PACK } from '../../packs/knecta-fixture/pack';
import { KNECTA_TWO_SOURCES_PACK as PACK } from '../../packs/knecta-two-sources/pack';
import { MODEL_SOURCES } from '../../packs/knecta-two-sources/__tests__/two-databases';
import { loadPack } from '../../suites/suite-registry';
import { ComponentChecksService } from '../component-checks.service';

const suite = loadPack(PACK);
const def = PACK.buildSemanticModel().semantic_model[0];

async function check(checkStatus: string) {
  const crossing = PACK.sources!.crossingRelationships;
  const joinPaths = new JoinPathResolverService({} as any, unchangedGraphs);
  jest.spyOn(joinPaths, 'getTopology').mockResolvedValue({
    datasets: def.datasets.map((d) => d.name),
    edges: def.relationships!.map((r) => ({
      fromDataset: r.from, toDataset: r.to, relationshipName: r.name, fromColumns: r.from_columns, toColumns: r.to_columns,
      // As the graph gives them, before the sources of an answer decide
      ...(crossing.includes(r.name) ? { crossSource: true, usable: false, blockedBy: 'not_checked' } : {}),
    })),
    sourceKeys: new Map(def.datasets.map((d) => [d.name, statedSourceKey(d)])),
  } as any);
  const prisma = {
    ontology: { findUniqueOrThrow: async () => ({ semanticModelId: 'm' }) },
    semanticModelSource: { findMany: async () => MODEL_SOURCES.map((s) => ({ ...s, connection: { name: s.connectionName, dbType: s.dbType } })) },
    semanticModel: { findUniqueOrThrow: async () => ({ model: PACK.buildSemanticModel() }) },
    semanticModelElement: {
      findMany: async () => crossing.map((key) => ({ kind: 'relationship', key, reviewStatus: 'needs_review', checkStatus, reasonCode: null, inModel: true, decidedAt: null })),
    },
  };
  const service = new ComponentChecksService(prisma as any, {} as any, {} as any, joinPaths, {} as any, {} as any);
  const datasetTables = new Map(def.datasets.map((d) => [d.name, d.name]));
  return (service as any).joinPathCheck(suite, 'onto', datasetTables);
}

it('resolves every reference join across the connections once their relationships are confirmed', async () => {
  const result = await check('passed');
  const across = result.perQuestion.filter((q: any) => q.questionId.startsWith('ts_x_'));
  expect(across.length).toBeGreaterThanOrEqual(8);
  expect(result.perQuestion.filter((q: any) => !['passed', 'skipped'].includes(q.outcome))).toEqual([]);
  expect(across.filter((q: any) => q.outcome === 'passed').length).toBeGreaterThanOrEqual(8);
  expect(result.outcome).toBe('passed');
});

it('fails those questions while the relationships are not confirmed, and only those', async () => {
  const result = await check('not_checked');
  const failed = result.perQuestion.filter((q: any) => q.outcome === 'failed').map((q: any) => q.questionId);
  expect(failed).toContain('ts_x_tickets_by_segment');
  expect(failed.every((id: string) => id.startsWith('ts_x_'))).toBe(true);
});

it('a suite of one connection asks the resolver as before', async () => {
  const resolve = jest.fn(async (..._args: unknown[]) => ({ status: 'unknown_dataset', unknown: [] }));
  const service = new ComponentChecksService({} as any, {} as any, {} as any, { resolve } as any, {} as any, {} as any);
  await (service as any).joinPathCheck(loadPack(KNECTA_FIXTURE_PACK), 'onto', new Map());
  expect(resolve.mock.calls.length).toBeGreaterThan(0);
  expect(resolve.mock.calls.every((args) => args.length === 2)).toBe(true);
});
