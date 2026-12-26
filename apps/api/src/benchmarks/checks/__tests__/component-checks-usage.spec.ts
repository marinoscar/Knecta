/** #990: what a component-check run embeds is benchmark work of the person who started it, and counts toward no cap. */
import { Logger } from '@nestjs/common';
import { recordingEmbeddings } from '../../../../test/helpers/recording-embeddings';
import { startAiUsage } from '../../../ai-usage/ai-usage-context';
import { SuiteRegistry } from '../../suites/suite-registry';
import { ComponentChecksService } from '../component-checks.service';

const USER = 'user-1';
const RUN = 'run-1';

it('one row per question, for the starter, as benchmarks', async () => {
  for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  const registry = new SuiteRegistry();
  const suite = registry.load('knecta-fixture');
  const install = { suiteKey: 'knecta-fixture', status: 'ready', ontologyId: 'ont-1', suiteVersion: String(suite.manifest.version) };
  const prisma: any = {
    benchmarkCheckRun: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: any) => ({ id: RUN, ...data })),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    benchmarkSuiteInstall: { findUnique: jest.fn(async () => install) },
    ontology: { findUnique: jest.fn(async () => ({ status: 'ready' })) },
    auditEvent: { create: jest.fn(async () => ({})) },
  };
  prisma.$transaction = jest.fn(async (work: any) => work(prisma));
  const { embeddings, rows } = recordingEmbeddings();
  const grounding: any = {
    // As the grounding service does: the question is embedded in the context of its caller
    buildContextPack: jest.fn(async (_id: string, question: string) => {
      await embeddings.getProvider().generateEmbedding(question);
      throw new Error('no graph here');
    }),
  };
  const checks = new ComponentChecksService(prisma, registry, grounding, {} as any, {} as any, embeddings);

  await startAiUsage({ userId: 'someone-else', feature: 'business_search' }, () => checks.start('knecta-fixture', USER));
  await checks.waitForIdle('knecta-fixture');

  expect(grounding.buildContextPack).toHaveBeenCalled();
  expect(rows).toHaveLength(grounding.buildContextPack.mock.calls.length);
  for (const row of rows) {
    expect(row).toMatchObject({
      kind: 'embedding', userId: USER, feature: 'benchmarks', countsTowardCap: false, sourceType: 'benchmark_check_run', sourceId: RUN,
    });
  }
  jest.restoreAllMocks();
});
