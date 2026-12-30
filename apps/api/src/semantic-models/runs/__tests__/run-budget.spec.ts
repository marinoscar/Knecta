/** The daily token cap in generation runs (#991): refused at the start, and stopped before the next model call. */
import { Logger } from '@nestjs/common';
import { AiUsageCallbackHandler } from '../../../ai-usage/ai-usage-callback';
import { assertAiBudgetForCall, setAiBudgetGate, startAiUsage } from '../../../ai-usage/ai-usage-context';
import { TokenBudgetExceededException } from '../../../ai-usage/token-budget.exception';
import { StubChatModel } from '../../../data-agent/agent/utils/__tests__/stub-chat-model';
import { recordedChatModel } from '../../../../test/helpers/ai-usage.helper';
import { capReached } from '../../../../test/helpers/budget-gate';
import { stubDiscovery, stubLlm, stubPrisma, oneSource } from '../../agent/__tests__/helpers/generation-stubs';
import { buildAgentGraph } from '../../agent/graph';
import { NO_PROGRESS } from '../../agent/run-progress';
import { createRegenerationRunSchema } from '../../dto/create-regeneration-run.dto';
import { SemanticModelRegenerationService } from '../../regeneration/regeneration.service';
import { startedRun } from './helpers/run-store';
import { asAdmin } from '../../../../test/helpers/people';

describe('generation runs at the daily cap', () => {
  afterEach(() => setAiBudgetGate(null));

  it('is refused before the run is stored', async () => {
    const gate = capReached();
    const work = jest.fn();
    await expect(startedRun(work)).rejects.toMatchObject({ status: 429, response: { code: 'TOKEN_BUDGET_EXCEEDED' } });
    expect(gate.mock.calls).toEqual([['u1']]);
    expect(work).not.toHaveBeenCalled();
  });

  it('a regeneration is refused before its context is saved or its model read', async () => {
    capReached();
    const context = { saveFromRun: jest.fn() };
    const jobs = { start: jest.fn() };
    // Any other access would fail
    const service = new SemanticModelRegenerationService({} as any, {} as any, {} as any, context as any, jobs as any);
    const input = createRegenerationRunSchema.parse({ scope: 'datasets', datasets: ['orders'], contextMode: 'override', context: 'x', saveContext: true });
    await expect((service.createRun as any)('model-1', input, asAdmin('u1'))).rejects.toBeInstanceOf(TokenBudgetExceededException);
    expect(context.saveFromRun).not.toHaveBeenCalled();
    expect(jobs.start).not.toHaveBeenCalled();
  });

  it('a run that reaches it ends failed with the code before the next call', async () => {
    // The start and the first call pass
    capReached(2);
    const { model, rows } = recordedChatModel();
    const run = await startedRun(async () => {
      await model.invoke('q');
      await model.invoke('q');
    });
    await run.done;
    expect(run.row).toMatchObject({ status: 'failed', progress: expect.objectContaining({ errorCode: 'TOKEN_BUDGET_EXCEEDED' }) });
    expect(rows).toHaveLength(1);
  });

  it('one that is part of a benchmark is never refused', async () => {
    const gate = capReached();
    const { callTwice, rows } = recordedChatModel();
    const run = await startAiUsage({ userId: 'u1', feature: 'benchmarks', countsTowardCap: false }, () => startedRun(callTwice, {}, { partOfJob: true }));
    await run.done;
    expect(run.row.progress.errorCode).not.toBe('TOKEN_BUDGET_EXCEEDED');
    expect(rows).toHaveLength(2);
    expect(gate).not.toHaveBeenCalled();
  });

  it('a recorder that throws never fails a call, although the check may', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const record = jest.fn(async () => Promise.reject(new Error('no database')));
    const model = new AiUsageCallbackHandler('openai', 'gpt-5-mini', { record } as any).attachTo(new StubChatModel({ replies: {} }));
    await expect(startAiUsage({ userId: 'u1', feature: 'semantic_model_generation', checkEachCall: true }, () => model.invoke('q'))).resolves.toBeDefined();
    expect(record).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('no database');
    warn.mockRestore();
  });

  /** The whole graph; the call numbered `allowed` + 1 is refused. */
  async function generate(allowed: number) {
    capReached(allowed);
    const names: string[] = [];
    const finding = { elementKey: 'orders.status', kind: 'wrong_description', message: 'm', suggestedFix: 'Explain it' };
    const edit = { elementKey: 'orders.status', description: 'Order status', label: null, synonyms: null, instructions: null, is_time: null };
    const metric = { name: 'revenue', dataset: 'orders', expression: 'SUM(orders.amount)', description: 'd', synonyms: [], label: 'Revenue' };
    const llm: any = stubLlm({}, { metrics: [metric] }, { verifier: [{ findings: [finding] }, { findings: [] }], repair: [{ edits: [edit] }] });
    const structured = llm.withStructuredOutput;
    llm.withStructuredOutput = (schema: unknown, opts: { name: string }) => ({
      invoke: async (messages: any) => {
        await assertAiBudgetForCall();
        names.push(opts.name);
        return structured(schema, opts).invoke(messages);
      },
    });
    const prisma = stubPrisma();
    const graph = buildAgentGraph(llm, stubDiscovery() as any, prisma, NO_PROGRESS, 'run-1', jest.fn());
    const work = startAiUsage({ userId: 'user-1', feature: 'semantic_model_generation', checkEachCall: true }, () =>
      graph.invoke({ ...oneSource(['public.orders', 'public.customers']), userId: 'user-1', runId: 'run-1', modelName: 'Shop' } as any),
    );
    const error = await work.then(() => null, (e: unknown) => e);
    return { error, names, stored: prisma.semanticModel.create.mock.calls.length };
  }

  it('no step of the graph hides the refusal: whichever call meets it, the run ends and no model is stored', async () => {
    const whole = await generate(Infinity);
    expect(whole).toMatchObject({ error: null, stored: 1 });
    expect(new Set(whole.names)).toEqual(
      new Set(['describe_dataset', 'generate_relationships', 'propose_metrics', 'verify_model', 'repair_model', 'suggest_domains']),
    );
    for (let allowed = 0; allowed < whole.names.length; allowed++) {
      const { error, names, stored } = await generate(allowed);
      expect([allowed, error instanceof TokenBudgetExceededException, stored]).toEqual([allowed, true, 0]);
      expect(names).toHaveLength(allowed);
    }
  });
});
