/**
 * Who, what and where each entry point records its model calls for (#989). The
 * answers of the Data Agent are in `query-datasets-run.spec.ts`, the trials of a
 * benchmark in `trial-executor.spec.ts`.
 */
import { Logger } from '@nestjs/common';
import { fakeSuiteJobs } from '../../../test/helpers/suite-jobs.fake';
import { recordedChatModel } from '../../../test/helpers/ai-usage.helper';
import { SuiteJobs } from '../../benchmarks/suites/suite-jobs';
import { JobRunner } from '../../common/jobs/job-runner';
import { LlmModelsService } from '../../llm/llm-models.service';
import { ModelTestProof } from '../../llm/model-test-proof';
import { LlmProvidersController } from '../../llm/llm-providers.controller';
import { DomainSuggestionService } from '../../ontologies/business/domain-suggestion.service';
import { DatasetQueryDraftService } from '../../semantic-models/dataset-queries/dataset-query-draft.service';
import { SemanticModelDomainsService } from '../../semantic-models/domains/semantic-model-domains.service';
import { DraftsService } from '../../semantic-models/drafts/drafts.service';
import { startedRun } from '../../semantic-models/runs/__tests__/helpers/run-store';
import { SuggestionsService } from '../../semantic-models/suggestions/suggestions.service';
import { SYNONYM_JOB, SynonymJobsService } from '../../semantic-models/suggestions/synonym-jobs.service';
import { currentAiUsage, startAiUsage, type AiUsageContext } from '../ai-usage-context';
import { asAdmin } from '../../../test/helpers/people';

const USER = 'user-1';
const ID = 'subject-1';

beforeEach(() => {
  for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('work inside a request', () => {
  /** A service whose first use of any dependency notes the context and ends the work: whatever follows runs in it too. */
  async function contextOf<S>(service: new (...deps: any[]) => S, call: (service: S) => Promise<unknown>) {
    let seen: AiUsageContext | undefined;
    const stop = () => {
      seen = currentAiUsage();
      throw new Error('seen');
    };
    const dependency: any = new Proxy(stop, { get: () => dependency });
    const instance = new service(...Array(8).fill(dependency));
    // The context of a request that did something else before does not matter
    await startAiUsage({ userId: 'other', feature: 'business_search' }, () => expect(call(instance)).rejects.toThrow('seen'));
    return seen;
  }

  it.each([
    ['suggestions for an element', 'semantic_model_suggestions', 'semantic_model', () => contextOf(SuggestionsService, (s) => s.suggestForElement(ID, 'e', {} as any, asAdmin(USER)))],
    ['synonyms of several fields', 'semantic_model_suggestions', 'semantic_model', () => contextOf(SuggestionsService, (s) => s.suggestFieldSynonyms(ID, 'd', {} as any, asAdmin(USER)))],
    ['a draft', 'semantic_model_drafts', 'semantic_model', () => contextOf(DraftsService, (s) => s.draft(ID, {} as any, asAdmin(USER)))],
    ['a dataset query draft', 'semantic_model_drafts', 'semantic_model', () => contextOf(DatasetQueryDraftService, (s) => s.draft(ID, {} as any, asAdmin(USER)))],
    ['domains of a semantic model', 'domain_suggestions', 'semantic_model', () => contextOf(SemanticModelDomainsService, (s) => s.suggest(ID, {}, asAdmin(USER)))],
    ['domains of an ontology', 'domain_suggestions', 'ontology', () => contextOf(DomainSuggestionService, (s) => s.suggest(ID, {} as any, USER))],
  ] as const)('%s', async (_name, feature, sourceType, context) => {
    await expect(context()).resolves.toEqual({ userId: USER, feature, sourceType, sourceId: ID });
  });

  it('a provider test', async () => {
    const { callTwice, attribution } = recordedChatModel();
    const settings: any = { getSettings: async () => ({}) };
    await new LlmProvidersController({ testProvider: callTwice } as any, {} as any, settings, {} as any).test(ID, USER);
    const row = { userId: USER, feature: 'provider_test', countsTowardCap: true, sourceType: 'llm_provider', sourceId: ID };
    expect(attribution()).toEqual([row, row]);
  });

  it('a model test (#1390)', async () => {
    const { callTwice, attribution } = recordedChatModel();
    const prisma: any = { llmProvider: { findUnique: async () => ({ id: ID, type: 'openai' }) }, llmModel: { findFirst: async () => null }, auditEvent: { create: async () => undefined } };
    const providers: any = { readConfig: () => ({ apiKey: 'k' }), testProof: new ModelTestProof(Buffer.alloc(32)) };
    const llm: any = { getProviderTestModels: () => ({ connection: async () => { await callTwice(); throw new Error('enough'); } }) };
    await new LlmModelsService(prisma, providers, llm, { getSettings: async () => ({}) } as any, {} as any).testUnsaved(ID, { model: 'model-a' }, USER);
    const row = { userId: USER, feature: 'provider_test', countsTowardCap: true, sourceType: 'llm_provider', sourceId: ID };
    expect(attribution()).toEqual([row, row]);
  });
});

describe('work in the background', () => {
  it('bulk synonym suggestions, for the job', async () => {
    const { callTwice, attribution } = recordedChatModel();
    let checkEachCall: boolean | undefined;
    const prisma: any = {
      $transaction: async (fn: any) => fn(prisma),
      $executeRaw: async () => 1,
      $queryRaw: async () => [{ status: 'ready' }],
      semanticModel: { findUnique: async () => ({ status: 'ready' }) },
      semanticModelSuggestionJob: { create: async ({ data }: any) => ({ id: 'job-1', startedAt: new Date(), updatedAt: new Date(), startedByUser: null, ...data }), updateMany: async () => ({ count: 1 }), findUnique: async () => null },
      auditEvent: { create: async () => undefined },
    };
    const suggestions: any = {
      prepareBulk: async () => ({ model: { id: 'model-1' }, contextUsed: 'none' }),
      runBulk: async () => {
        checkEachCall = currentAiUsage()?.checkEachCall;
        await callTwice();
      },
    };
    const runner = new JobRunner();
    await new SynonymJobsService(prisma, suggestions, runner).start('model-1', { mode: 'grounded' }, asAdmin(USER));
    await runner.held(SYNONYM_JOB).get('job-1')?.run?.done;
    const row = { userId: USER, feature: 'semantic_model_suggestions', countsTowardCap: true, sourceType: 'semantic_model_suggestion_job', sourceId: 'job-1' };
    expect(attribution()).toEqual([row, row]);
    expect(checkEachCall).toBe(true);
  });

  it('a generation run, for the person who started it', async () => {
    const { callTwice, attribution } = recordedChatModel();
    let checkEachCall: boolean | undefined;
    const { done } = await startAiUsage({ userId: 'other', feature: 'business_search' }, () =>
      startedRun(async () => {
        checkEachCall = currentAiUsage()?.checkEachCall;
        await callTwice();
      }),
    );
    await done;
    const row = { userId: 'u1', feature: 'semantic_model_generation', countsTowardCap: true, sourceType: 'semantic_model_run', sourceId: 'run-1' };
    expect(attribution()).toEqual([row, row]);
    expect(checkEachCall).toBe(true);
  });

  it('a benchmark suite operation and the generation run that is part of it are the benchmark\'s, and never count', async () => {
    const { callTwice, attribution } = recordedChatModel();
    let checkEachCall: boolean | undefined;
    const prisma: any = { benchmarkSuiteJob: fakeSuiteJobs().table, $transaction: async (fn: any) => fn(prisma) };
    const jobs = new SuiteJobs(prisma, new JobRunner(), {
      name: 'benchmark_generated', noun: 'jobs', slot: 'generated', kinds: ['generate'], title: (key) => key, interrupted: async () => undefined,
    });
    const { job } = await jobs.create('generate', USER, async () => ({ id: 'install-1' }));
    const failed = jest.fn();
    jobs.start('suite', USER, job, async () => {
      await callTwice();
      const { done } = await startedRun(async () => {
        checkEachCall = currentAiUsage()?.checkEachCall;
        await callTwice();
      }, {}, { partOfJob: true });
      await done;
    }, failed);
    await jobs.waitForIdle('suite');
    expect(failed).not.toHaveBeenCalled();
    const row = { userId: USER, feature: 'benchmarks', countsTowardCap: false, sourceType: 'benchmark_suite_job', sourceId: job.id };
    expect(attribution()).toEqual([row, row, row, row]);
    expect(checkEachCall).toBeUndefined();
  });
});
