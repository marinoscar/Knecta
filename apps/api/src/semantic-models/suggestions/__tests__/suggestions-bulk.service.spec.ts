import { assertAiBudgetForCall, setAiBudgetGate } from '../../../ai-usage/ai-usage-context';
import { capReached } from '../../../../test/helpers/budget-gate';
import { Logger } from '@nestjs/common';
import { createFakePrisma } from '../../elements/__tests__/fake-prisma';
import { JobRunner } from '../../../common/jobs/job-runner';
import { SYNONYM_JOB, SynonymJobsService } from '../synonym-jobs.service';
import { SuggestionsService, type BulkSynonymsRequest } from '../suggestions.service';
import { bulkPromptFields, creative, fakeSuggestLlm, FakeSuggestLlm, grounded } from './fake-suggest-llm';
import { asAdmin } from '../../../../test/helpers/people';

/**
 * SMS.4 (#463), a background job since #827: targets, batching per dataset at
 * min(40, columnsPerCall), the 200-field cap, at most two calls at a time,
 * failed batches in `skipped`, a failed job when all fail, one audit entry
 * without text, and never a write.
 */
const MODEL_ID = 'm-bulk';
const SAVED = 'Fiscal year starts in July.';

const fld = (name: string, synonyms: string[] = []) => ({
  name,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
  label: name,
  ai_context: { synonyms },
});

function doc(wideFields: number) {
  return {
    semantic_model: [
      {
        name: 'shop',
        datasets: [
          {
            name: 'orders',
            source: 'db.public.orders',
            fields: [fld('ord_dt', ['order date']), fld('ship_dt'), fld('sts_cd')],
          },
          { name: 'customers', source: 'db.public.customers', fields: [fld('region', ['territory']), fld('cust_nm')] },
          { name: 'wide', source: 'db.public.wide', fields: Array.from({ length: wideFields }, (_, i) => fld(`c${String(i).padStart(3, '0')}`)) },
        ],
      },
    ],
  };
}

describe('Bulk synonym suggestions (SMS.4)', () => {
  let store: any;
  let traces: any[];
  let llmService: any;
  let fake: FakeSuggestLlm;
  let service: SuggestionsService;
  let runner: JobRunner;
  let jobs: SynonymJobsService;
  let settings: any;
  const ids: Record<string, string> = {};

  /** Answers every field of the prompt with `term <field>` and a repeat of its raw name. */
  const echo = (prompt: string) => ({
    fields: bulkPromptFields(prompt).map((name) => ({ name, suggestions: [grounded(`term ${name}`), grounded(name), creative(`idea ${name}`)] })),
  });

  async function seed(wideFields: number) {
    store = createFakePrisma();
    traces = [];
    store.llmTrace = {
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `trace-${traces.length + 1}`, ...data };
        traces.push(row);
        return { id: row.id };
      }),
    };
    await store.semanticModel.create({ data: { id: MODEL_ID, name: 'shop', model: doc(wideFields), modelVersion: 2, generationContext: SAVED } });
    for (const ds of doc(wideFields).semantic_model[0].datasets) {
      ids[ds.name] = (await store.semanticModelElement.create({ data: { semanticModelId: MODEL_ID, kind: 'dataset', key: ds.name } })).id;
      for (const f of ds.fields) {
        const key = `${ds.name}.${f.name}`;
        ids[key] = (await store.semanticModelElement.create({ data: { semanticModelId: MODEL_ID, kind: 'field', key } })).id;
      }
    }
    const agentService: any = { resolveAgentConfig: jest.fn(async () => ({ provider: 'openai', agentConfig: {} })) };
    const systemSettings: any = { getSettings: jest.fn(async () => settings) };
    service = new SuggestionsService(store, llmService, agentService, systemSettings);
    runner = new JobRunner();
    jobs = new SynonymJobsService(store, service, runner);
  }

  /** The job at its end. */
  async function run(req: BulkSynonymsRequest, userId = 'u') {
    const { jobId, progress } = await jobs.start(MODEL_ID, req, asAdmin(userId));
    expect(progress.status).toBe('running');
    await runner.held(SYNONYM_JOB).get(jobId)?.run?.done;
    return jobs.get(MODEL_ID, jobId, { id: userId, roles: [], permissions: [] });
  }

  async function suggest(req: BulkSynonymsRequest, userId?: string) {
    const { progress, result } = await run(req, userId);
    expect(progress).toMatchObject({ status: 'completed', percent: 100 });
    return result!;
  }

  function useLlm(answer: (prompt: string) => unknown, opts: { throws?: boolean; delayMs?: number } = {}) {
    fake = fakeSuggestLlm(answer, opts);
    llmService.getChatModel.mockResolvedValue(fake.llm);
  }

  beforeEach(async () => {
    settings = {};
    llmService = {
      resolveSemanticModelPhaseConfig: jest.fn(async () => ({ config: { temperature: 0.2 }, info: { model: 'gpt-test', reasoningEffort: null, temperature: 0.2 } })),
      getChatModel: jest.fn(),
    };
    await seed(12);
  });

  const audits = () => store.audits.filter((a: any) => a.action === 'semantic_model.suggestions_requested');
  const model = () => store.models.find((m: any) => m.id === MODEL_ID);

  it('default targets: fields without synonyms, batched per dataset at columnsPerCall; nothing written; one audit', async () => {
    settings = { semanticModel: { describe: { columnsPerCall: 5 } } };
    useLlm(echo);
    const before = JSON.stringify(model());
    const elementsBefore = JSON.stringify(store.elements);
    const res = await suggest({ mode: 'grounded' }, 'user-1');

    // orders: ship_dt, sts_cd (ord_dt has a synonym); customers: cust_nm; wide: 12 → 5 + 5 + 2
    expect(fake.prompts.map(bulkPromptFields)).toEqual([
      ['ship_dt', 'sts_cd'],
      ['cust_nm'],
      ['c000', 'c001', 'c002', 'c003', 'c004'],
      ['c005', 'c006', 'c007', 'c008', 'c009'],
      ['c010', 'c011'],
    ]);
    expect(res.batches).toBe(5);
    expect(res.fieldCount).toBe(15);
    expect(res.truncated).toBe(false);
    expect(res.skipped).toEqual([]);
    expect(res.contextUsed).toBe('model');
    expect(res.traceIds).toEqual(['trace-1', 'trace-2', 'trace-3', 'trace-4', 'trace-5']);
    expect(traces.every((t) => t.purpose === 'suggest_synonyms_bulk' && t.semanticModelId === MODEL_ID)).toBe(true);
    expect(res.items[0]).toEqual({
      elementId: ids['orders.ship_dt'],
      dataset: 'orders',
      field: 'ship_dt',
      // the raw name is dropped; grounded mode drops creative ones
      suggestions: [{ text: 'term ship_dt', kind: 'grounded', reason: expect.any(String) }],
    });
    expect(res.items.map((i) => i.elementId)).not.toContain(ids['orders.ord_dt']);

    expect(JSON.stringify(model())).toBe(before);
    expect(JSON.stringify(store.elements)).toBe(elementsBefore);
    expect(audits()).toHaveLength(1);
    expect(audits()[0].meta).toMatchObject({
      semanticModelId: MODEL_ID,
      bulk: true,
      target: 'synonyms',
      mode: 'grounded',
      outcome: 'ok',
      fieldCount: 15,
      datasetCount: 3,
      batches: 5,
      failedBatches: 0,
      count: 15,
      truncated: false,
      contextUsed: 'model',
    });
    expect(JSON.stringify(audits())).not.toMatch(/term |Fiscal|idea /);
  });

  it('batches hold at most 40 fields even when columnsPerCall is higher', async () => {
    await seed(90);
    settings = { semanticModel: { describe: { columnsPerCall: 200 } } };
    useLlm(echo);
    const res = await suggest({ mode: 'grounded', datasets: ['wide'] }, 'u');
    expect(fake.prompts.map((p) => bulkPromptFields(p).length)).toEqual([40, 40, 10]);
    expect(res.fieldCount).toBe(90);
  });

  it('caps at 200 fields (truncated) and runs at most two batches at a time', async () => {
    await seed(230);
    useLlm(echo, { delayMs: 5 });
    const res = await suggest({ mode: 'grounded' }, 'u');
    expect(res.truncated).toBe(true);
    expect(res.fieldCount).toBe(200);
    expect(res.items).toHaveLength(200);
    // 2 orders + 1 customers + 197 wide (40 per batch)
    expect(fake.prompts.map((p) => bulkPromptFields(p).length)).toEqual([2, 1, 40, 40, 40, 40, 37]);
    expect(fake.stats.maxInFlight).toBe(2);
    expect(audits()[0].meta).toMatchObject({ truncated: true, fieldCount: 200, batches: 7 });
  });

  it('explicit element ids cover fields with synonyms too; bad ids and datasets go to skipped', async () => {
    useLlm(echo);
    const res = await suggest(
      {
        mode: 'creative',
        elementIds: [ids['orders.ord_dt'], ids['customers'], '00000000-0000-4000-8000-000000000000', ids['customers.cust_nm']],
        datasets: ['orders', 'customers', 'missing'],
      },
      'u',
    );
    expect(fake.prompts.map(bulkPromptFields)).toEqual([['ord_dt'], ['cust_nm']]);
    expect(res.items.map((i) => [i.field, i.suggestions.map((s) => s.text)])).toEqual([
      ['ord_dt', ['term ord_dt', 'idea ord_dt']],
      ['cust_nm', ['term cust_nm', 'idea cust_nm']],
    ]);
    expect(res.skipped).toEqual([
      { dataset: 'missing', reason: 'dataset_not_found' },
      { elementId: ids['customers'], dataset: 'customers', reason: 'not_a_field' },
      { elementId: '00000000-0000-4000-8000-000000000000', dataset: '', reason: 'not_found' },
    ]);
  });

  it('rejected or out-of-model fields are never default targets; given by id they are skipped', async () => {
    const r = store.elements.find((e: any) => e.key === 'orders.ship_dt');
    r.reviewStatus = 'rejected';
    useLlm(echo);
    const res = await suggest({ mode: 'grounded', datasets: ['orders'] }, 'u');
    expect(res.items.map((i) => i.field)).toEqual(['sts_cd']);
    const byId = await suggest({ mode: 'grounded', elementIds: [r.id, ids['orders.sts_cd']] }, 'u');
    expect(byId.skipped).toEqual([{ elementId: r.id, dataset: 'orders', field: 'ship_dt', reason: 'not_in_model' }]);
    expect(byId.items.map((i) => i.field)).toEqual(['sts_cd']);
  });

  it('a failed batch puts its fields in skipped and the others go on', async () => {
    settings = { semanticModel: { describe: { columnsPerCall: 5 } } };
    useLlm((prompt) => {
      const names = bulkPromptFields(prompt);
      if (names.includes('cust_nm')) throw new Error('provider unavailable');
      if (names.includes('c005')) return { nope: true };
      return echo(prompt);
    });
    const logSpies = (['log', 'warn', 'error', 'debug'] as const).map((m) => jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined));
    try {
      const res = await suggest({ mode: 'grounded' }, 'u');
      expect(res.items.map((i) => i.field)).toEqual(['ship_dt', 'sts_cd', 'c000', 'c001', 'c002', 'c003', 'c004', 'c010', 'c011']);
      expect(res.skipped).toEqual([
        { elementId: ids['customers.cust_nm'], dataset: 'customers', field: 'cust_nm', reason: 'llm_error' },
        ...['c005', 'c006', 'c007', 'c008', 'c009'].map((f) => ({ elementId: ids[`wide.${f}`], dataset: 'wide', field: f, reason: 'invalid_response' })),
      ]);
      expect(res.traceIds).toHaveLength(5);
      expect(audits()).toHaveLength(1);
      expect(audits()[0].meta).toMatchObject({ outcome: 'partial', failedBatches: 2, skippedCount: 6, batches: 5 });
      for (const spy of logSpies) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toMatch(/Fiscal|term /);
    } finally {
      logSpies.forEach((s) => s.mockRestore());
    }
  });

  it('the job fails with suggestions_failed when every batch fails, audited once', async () => {
    useLlm(() => null, { throws: true });
    const logSpies = (['log', 'warn'] as const).map((m) => jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined));
    try {
      const { progress, result } = await run({ mode: 'grounded' });
      expect(progress).toMatchObject({ status: 'failed', errorCode: 'suggestions_failed' });
      expect(result).toMatchObject({ items: [], batches: 3 });
      expect(audits()).toHaveLength(1);
      expect(audits()[0].meta).toMatchObject({ outcome: 'failed', failedBatches: 3, count: 0 });
    } finally {
      logSpies.forEach((s) => s.mockRestore());
    }
  });

  it('no target: no model call, empty answer', async () => {
    useLlm(echo);
    const res = await suggest({ mode: 'grounded', datasets: ['customers'], elementIds: [ids['orders.ship_dt']] }, 'u');
    expect(res).toMatchObject({ items: [], skipped: [], batches: 0, fieldCount: 0, traceIds: [] });
    expect(fake.prompts).toHaveLength(0);
  });

  it('an override context is used for every batch and never saved', async () => {
    settings = { semanticModel: { describe: { columnsPerCall: 5 } } };
    useLlm(echo);
    const res = await suggest({ mode: 'grounded', context: 'Regions follow the sales map.' }, 'u');
    expect(res.contextUsed).toBe('override');
    expect(fake.prompts.every((p) => p.includes('Regions follow the sales map.') && !p.includes(SAVED))).toBe(true);
    expect(model().generationContext).toBe(SAVED);
  });

  it('bulk rate limit: 5 per user per minute, separate from the single-element limit', async () => {
    for (let i = 0; i < 5; i++) await service.checkBulkRateLimit('u1');
    await expect(service.checkBulkRateLimit('u1')).rejects.toThrow(expect.objectContaining({ status: 429 }));
    await expect(service.checkRateLimit('u1')).resolves.toBeUndefined();
    await expect(service.checkBulkRateLimit('u2')).resolves.toBeUndefined();
  });

  describe('the daily token cap (#991)', () => {
    afterEach(() => setAiBudgetGate(null));

    it('a job is refused before anything is stored', async () => {
      const gate = capReached();
      useLlm(echo);
      await expect(jobs.start(MODEL_ID, { mode: 'grounded' }, asAdmin('user-1'))).rejects.toMatchObject({ status: 429, response: { code: 'TOKEN_BUDGET_EXCEEDED' } });
      expect(gate.mock.calls).toEqual([['user-1']]);
      await expect(jobs.latest(MODEL_ID, 'user-1')).rejects.toMatchObject({ status: 404 });
      expect(fake.prompts).toEqual([]);
      expect(audits()).toEqual([]);
    });

    it('a job that reaches it ends with the code, keeps the answered batches and asks no more', async () => {
      settings = { semanticModel: { describe: { columnsPerCall: 5 } } };
      // As the recorder of a real model does before each call; the start and two calls pass
      const gate = capReached(3);
      useLlm(echo);
      const { withStructuredOutput } = fake.llm;
      fake.llm.withStructuredOutput = (...args: any[]) => {
        const { invoke } = withStructuredOutput(...args);
        return { invoke: async (messages: any) => (await assertAiBudgetForCall(), invoke(messages)) };
      };
      const { progress, result } = await run({ mode: 'grounded' }, 'user-1');
      expect(progress).toMatchObject({ status: 'failed', errorCode: 'TOKEN_BUDGET_EXCEEDED' });
      expect(fake.prompts).toHaveLength(2);
      expect(result!.items.map((i) => i.field)).toEqual(fake.prompts.flatMap(bulkPromptFields));
      expect(traces).toHaveLength(2);
      // 5 batches: at most the two under way are refused
      expect(gate.mock.calls.length).toBeLessThanOrEqual(5);
      expect(audits()[0].meta).toMatchObject({ outcome: 'failed', errorCode: 'TOKEN_BUDGET_EXCEEDED' });
    });
  });
});
