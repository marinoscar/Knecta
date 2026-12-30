import { Logger } from '@nestjs/common';
import { createFakePrisma } from '../../elements/__tests__/fake-prisma';
import { SuggestionsService } from '../suggestions.service';
import { creative, fakeSuggestLlm, FakeSuggestLlm, grounded } from './fake-suggest-llm';
import { asAdmin } from '../../../../test/helpers/people';

const MODEL_ID = 'm-1';
const SAVED = 'Fiscal year starts in July.';
const OVERRIDE = 'Dates are shipment dates in UTC.';

function doc() {
  const field = (name: string, label: string, synonyms: string[], extra: Record<string, unknown> = {}) => ({
    name,
    expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
    label,
    ai_context: { synonyms, data_type: 'text', ...extra },
  });
  return {
    semantic_model: [
      {
        name: 'shop',
        datasets: [
          {
            name: 'orders',
            source: 'db.public.orders',
            label: 'Orders',
            ai_context: { synonyms: ['purchases'] },
            fields: [
              field('ord_dt', 'Order Date', ['order date']),
              field('ship_dt', 'Ship Date', []),
              field('sts_cd', 'Status Code', ['status'], { sample_data: ['A', 'C', 'P', 'Q', 'R', 'S'] }),
            ],
          },
          { name: 'customers', source: 'db.public.customers', label: 'Customers', ai_context: { synonyms: [] }, fields: [field('region', 'Region', ['territory'])] },
        ],
        relationships: [{ name: 'orders_to_customers', from: 'orders', to: 'customers', from_columns: ['ord_dt'], to_columns: ['region'] }],
        metrics: [{ name: 'order_count', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'COUNT(*)' }] } }],
      },
    ],
  };
}

describe('SuggestionsService (SMS.2)', () => {
  let store: any;
  let traces: any[];
  let llmService: any;
  let fake: FakeSuggestLlm;
  let service: SuggestionsService;
  let settings: any;
  const ids: Record<string, string> = {};

  async function setup(answer: (prompt: string) => unknown, opts: { throws?: boolean } = {}) {
    fake = fakeSuggestLlm(answer, opts);
    llmService.getChatModel.mockResolvedValue(fake.llm);
  }

  beforeEach(async () => {
    store = createFakePrisma();
    traces = [];
    store.llmTrace = {
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `trace-${traces.length + 1}`, ...data };
        traces.push(row);
        return { id: row.id };
      }),
    };
    await store.semanticModel.create({ data: { id: MODEL_ID, name: 'shop', model: doc(), modelVersion: 3, generationContext: SAVED } });
    for (const [kind, key, evidence] of [
      ['dataset', 'orders', { rowCountEstimate: 5000, sampledRows: 1000 }],
      ['field', 'orders.ord_dt', {}],
      ['field', 'orders.ship_dt', { distinctCount: 812, emptyShare: 0.02, sampledRows: 1000 }],
      ['field', 'orders.sts_cd', { distinctCount: 3, emptyShare: 0 }],
      ['relationship', 'orders_to_customers', {}],
      ['metric', 'order_count', {}],
    ] as const) {
      const row = await store.semanticModelElement.create({ data: { semanticModelId: MODEL_ID, kind, key, evidence } });
      ids[key] = row.id;
    }
    llmService = {
      resolveSemanticModelPhaseConfig: jest.fn(async (_p: string, _c: unknown, _phase: string, opts: any = {}) => {
        const temperature = opts.temperatureBoost ? Math.min(1, 0.2 + opts.temperatureBoost) : 0.2;
        return { config: { temperature }, info: { model: 'gpt-test', reasoningEffort: null, temperature } };
      }),
      getChatModel: jest.fn(),
    };
    settings = {};
    const agentService: any = { resolveAgentConfig: jest.fn(async () => ({ provider: 'openai', agentConfig: { temperature: 0.2 } })) };
    const systemSettings: any = { getSettings: jest.fn(async () => settings) };
    service = new SuggestionsService(store, llmService, agentService, systemSettings);
  });

  const model = () => store.models.find((m: any) => m.id === MODEL_ID);
  const audits = () => store.audits.filter((a: any) => a.action === 'semantic_model.suggestions_requested');

  it('grounded synonyms: code drops the raw name, existing synonyms and repeats; flags conflicts; traces and audits', async () => {
    await setup(() => ({
      suggestions: [
        grounded('shipping date'),
        grounded('SHIP_DT'),
        grounded('Shipping  Date'),
        grounded('order date'),
        grounded('territory'),
        creative('fulfilment date'),
        grounded('dispatch date'),
      ],
    }));
    const before = JSON.stringify(model());
    const res = await service.suggestForElement(MODEL_ID, ids['orders.ship_dt'], { target: 'synonyms', mode: 'grounded' }, asAdmin('user-1'));

    expect(res.contextUsed).toBe('model');
    expect(res.traceId).toBe('trace-1');
    expect(res.suggestions.map((s) => s.text)).toEqual(['shipping date', 'order date', 'territory', 'dispatch date']);
    expect(res.suggestions.every((s) => s.kind === 'grounded')).toBe(true);
    expect(res.suggestions.find((s) => s.text === 'order date')?.conflict).toEqual({ kind: 'field', name: 'orders.ord_dt', matchedOn: 'label' });
    expect(res.suggestions.find((s) => s.text === 'territory')?.conflict).toEqual({ kind: 'field', name: 'customers.region', matchedOn: 'synonym' });
    expect(res.suggestions.find((s) => s.text === 'shipping date')?.conflict).toBeUndefined();

    // One call on the suggest phase, at the configured temperature
    expect(llmService.resolveSemanticModelPhaseConfig).toHaveBeenCalledWith('openai', { temperature: 0.2 }, 'suggest', { temperatureBoost: 0 });
    expect(fake.prompts).toHaveLength(1);
    expect(fake.prompts[0]).toContain(SAVED);
    expect(fake.prompts[0]).toContain('"distinct":812');
    expect(fake.prompts[0]).toContain('Other fields of the dataset: ord_dt, sts_cd');

    expect(traces).toHaveLength(1);
    expect(traces[0]).toMatchObject({
      semanticModelId: MODEL_ID,
      phase: 'suggest',
      purpose: 'suggest_synonyms',
      provider: 'openai',
      model: 'gpt-test',
      temperature: 0.2,
      structuredOutput: true,
      promptTokens: 120,
      completionTokens: 30,
      totalTokens: 150,
      error: null,
    });
    expect(traces[0].semanticModelRunId).toBeUndefined();
    expect(traces[0].messageId).toBeUndefined();

    // Never writes the model or the element
    expect(JSON.stringify(model())).toBe(before);
    expect(audits()).toHaveLength(1);
    expect(audits()[0]).toMatchObject({
      actorUserId: 'user-1',
      targetId: MODEL_ID,
      meta: {
        semanticModelId: MODEL_ID,
        elementId: ids['orders.ship_dt'],
        elementKind: 'field',
        target: 'synonyms',
        mode: 'grounded',
        contextUsed: 'model',
        outcome: 'ok',
        count: 4,
        conflicts: 2,
        traceId: 'trace-1',
      },
    });
    expect(JSON.stringify(audits())).not.toMatch(/shipping|Fiscal/);
  });

  it('creative mode raises the temperature and adds creative suggestions to the grounded ones', async () => {
    await setup(() => ({
      suggestions: [creative('fulfilment date'), grounded('shipping date'), creative('send-out day'), grounded('shipped on')],
    }));
    const res = await service.suggestForElement(MODEL_ID, ids['orders.ship_dt'], { target: 'synonyms', mode: 'creative' }, asAdmin('user-1'));
    expect(res.suggestions.map((s) => [s.text, s.kind])).toEqual([
      ['shipping date', 'grounded'],
      ['shipped on', 'grounded'],
      ['fulfilment date', 'creative'],
      ['send-out day', 'creative'],
    ]);
    expect(llmService.resolveSemanticModelPhaseConfig).toHaveBeenCalledWith('openai', { temperature: 0.2 }, 'suggest', { temperatureBoost: 0.4 });
    expect(traces[0].temperature).toBeCloseTo(0.6);
    expect(fake.prompts[0]).toContain('"kind": "creative"');
  });

  it('an override context is used for this request only; an empty override means none', async () => {
    await setup(() => ({ suggestions: [grounded('shipping date')] }));
    const res = await service.suggestForElement(MODEL_ID, ids['orders.ship_dt'], { target: 'synonyms', mode: 'grounded', context: `  ${OVERRIDE} ` }, asAdmin('u'));
    expect(res.contextUsed).toBe('override');
    expect(fake.prompts[0]).toContain(OVERRIDE);
    expect(fake.prompts[0]).not.toContain(SAVED);
    expect(model().generationContext).toBe(SAVED);

    const none = await service.suggestForElement(MODEL_ID, ids['orders.ship_dt'], { target: 'synonyms', mode: 'grounded', context: '   ' }, asAdmin('u'));
    expect(none.contextUsed).toBe('none');
    expect(fake.prompts[1]).not.toContain(SAVED);
    expect(fake.prompts[1]).not.toContain('Context from the user');
  });

  it('no saved context and no override: contextUsed none', async () => {
    model().generationContext = null;
    await setup(() => ({ suggestions: [] }));
    const res = await service.suggestForElement(MODEL_ID, ids['orders.ship_dt'], { target: 'synonyms', mode: 'grounded' }, asAdmin('u'));
    expect(res).toEqual({ suggestions: [], contextUsed: 'none', traceId: 'trace-1' });
  });

  it('caps synonyms at count (at most 8) and descriptions at 3', async () => {
    await setup((prompt) =>
      prompt.includes('You suggest synonyms')
        ? { suggestions: Array.from({ length: 12 }, (_, i) => grounded(`term ${i}`)) }
        : { suggestions: Array.from({ length: 6 }, (_, i) => grounded(`Description number ${i}.`)) },
    );
    const eight = await service.suggestForElement(MODEL_ID, ids['orders.ship_dt'], { target: 'synonyms', mode: 'grounded' }, asAdmin('u'));
    expect(eight.suggestions).toHaveLength(8);
    const three = await service.suggestForElement(MODEL_ID, ids['orders.ship_dt'], { target: 'synonyms', mode: 'grounded', count: 3 }, asAdmin('u'));
    expect(three.suggestions).toHaveLength(3);
    const descriptions = await service.suggestForElement(MODEL_ID, ids['orders.ship_dt'], { target: 'description', mode: 'grounded', count: 8 }, asAdmin('u'));
    expect(descriptions.suggestions).toHaveLength(3);
    expect(traces.map((t) => t.purpose)).toEqual(['suggest_synonyms', 'suggest_synonyms', 'suggest_description']);
  });

  it('sends at most maxSampleValues stored values, none for a deny-pattern column', async () => {
    await setup(() => ({ suggestions: [] }));
    settings = { semanticModel: { profiling: { maxSampleValues: 2 } } };
    await service.suggestForElement(MODEL_ID, ids['orders.sts_cd'], { target: 'description', mode: 'grounded' }, asAdmin('u'));
    expect(fake.prompts[0]).toContain('"values":["A","C"]');
    expect(fake.prompts[0]).not.toContain('"P"');

    settings = { dataAgent: { valueIndex: { denyPatterns: ['sts'] } } };
    await service.suggestForElement(MODEL_ID, ids['orders.sts_cd'], { target: 'description', mode: 'grounded' }, asAdmin('u'));
    expect(fake.prompts[1]).not.toContain('"values":[');
  });

  it('dataset suggestions read the dataset facts and flag other datasets', async () => {
    await setup(() => ({ suggestions: [grounded('sales orders'), grounded('Customers'), grounded('purchases')] }));
    const res = await service.suggestForElement(MODEL_ID, ids['orders'], { target: 'synonyms', mode: 'grounded' }, asAdmin('u'));
    expect(res.suggestions.map((s) => s.text)).toEqual(['sales orders', 'Customers']);
    expect(res.suggestions[1].conflict).toEqual({ kind: 'dataset', name: 'customers', matchedOn: 'name' });
    expect(fake.prompts[0]).toContain('Estimated rows: 5000');
    expect(fake.prompts[0]).toContain('Fields: ord_dt, ship_dt, sts_cd');
  });

  it('400 SUGGESTIONS_NOT_SUPPORTED for synonyms of a relationship, 404 for an unknown element or model', async () => {
    await setup(() => ({ suggestions: [] }));
    await expect(
      service.suggestForElement(MODEL_ID, ids['orders_to_customers'], { target: 'synonyms', mode: 'grounded' }, asAdmin('u')),
    ).rejects.toMatchObject({ status: 400, response: { code: 'SUGGESTIONS_NOT_SUPPORTED' } });
    await expect(service.suggestForElement(MODEL_ID, 'nope', { target: 'synonyms', mode: 'grounded' }, asAdmin('u'))).rejects.toMatchObject({ status: 404 });
    await expect(service.suggestForElement('other', ids['orders'], { target: 'synonyms', mode: 'grounded' }, asAdmin('u'))).rejects.toMatchObject({ status: 404 });
    expect(fake.prompts).toHaveLength(0);
    expect(traces).toHaveLength(0);
  });

  it('a failed model call is traced with its error, audited without text, and answers 502', async () => {
    await setup(() => null, { throws: true });
    const logSpies = (['log', 'warn', 'error', 'debug'] as const).map((m) => jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined));
    try {
      await expect(service.suggestForElement(MODEL_ID, ids['orders.ship_dt'], { target: 'synonyms', mode: 'grounded' }, asAdmin('u'))).rejects.toMatchObject({
        status: 502,
        response: { code: 'SUGGESTIONS_FAILED' },
      });
      expect(traces[0]).toMatchObject({ phase: 'suggest', error: 'provider unavailable', responseContent: '' });
      expect(audits()[0].meta).toMatchObject({ outcome: 'llm_error', count: 0 });
      for (const spy of logSpies) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain('Fiscal');
    } finally {
      logSpies.forEach((s) => s.mockRestore());
    }
  });

  it('an answer outside the schema answers 502 SUGGESTIONS_INVALID_RESPONSE', async () => {
    await setup(() => ({ nope: true }));
    await expect(service.suggestForElement(MODEL_ID, ids['orders.ship_dt'], { target: 'synonyms', mode: 'grounded' }, asAdmin('u'))).rejects.toMatchObject({
      status: 502,
      response: { code: 'SUGGESTIONS_INVALID_RESPONSE' },
    });
    expect(audits()[0].meta).toMatchObject({ outcome: 'invalid_response' });
  });

  it('rate limit: 30 per user per minute, then 429', async () => {
    for (let i = 0; i < 30; i++) await service.checkRateLimit('u1');
    await expect(service.checkRateLimit('u1')).rejects.toThrow(expect.objectContaining({ status: 429 }));
    await expect(service.checkRateLimit('u2')).resolves.toBeUndefined();
  });

  describe('suggestFieldSynonyms (shared with SMS.4)', () => {
    it('one call for many fields; dedupes per field and flags conflicts across the model', async () => {
      await setup(() => ({
        fields: [
          { name: 'ship_dt', suggestions: [grounded('shipping date'), grounded('order date'), grounded('ship dt')] },
          { name: 'STS_CD', suggestions: [grounded('status'), grounded('order status'), creative('state')] },
          { name: 'invented', suggestions: [grounded('nothing')] },
        ],
      }));
      const res = await service.suggestFieldSynonyms(MODEL_ID, 'orders', { mode: 'grounded', fields: ['ship_dt', 'sts_cd'] }, asAdmin('user-1'));
      expect(fake.prompts).toHaveLength(1);
      expect(traces).toHaveLength(1);
      expect(traces[0]).toMatchObject({ purpose: 'suggest_synonyms_bulk', phase: 'suggest', semanticModelId: MODEL_ID });
      expect(res.contextUsed).toBe('model');
      expect(res.fields.map((f) => [f.key, f.suggestions.map((s) => s.text)])).toEqual([
        ['orders.ship_dt', ['shipping date', 'order date']],
        ['orders.sts_cd', ['order status']],
      ]);
      expect(res.fields[0].suggestions[1].conflict).toEqual({ kind: 'field', name: 'orders.ord_dt', matchedOn: 'label' });
      expect(audits()[0].meta).toMatchObject({ bulk: true, dataset: 'orders', fieldCount: 2, target: 'synonyms', count: 3, outcome: 'ok' });
      expect(JSON.stringify(audits())).not.toContain('shipping');
    });

    it('400 for unknown or no fields, 404 for an unknown dataset', async () => {
      await setup(() => ({ fields: [] }));
      await expect(service.suggestFieldSynonyms(MODEL_ID, 'orders', { mode: 'grounded', fields: ['nope'] }, asAdmin('u'))).rejects.toMatchObject({ status: 400 });
      await expect(service.suggestFieldSynonyms(MODEL_ID, 'orders', { mode: 'grounded', fields: [] }, asAdmin('u'))).rejects.toMatchObject({ status: 400 });
      await expect(service.suggestFieldSynonyms(MODEL_ID, 'nope', { mode: 'grounded', fields: ['a'] }, asAdmin('u'))).rejects.toMatchObject({ status: 404 });
      expect(fake.prompts).toHaveLength(0);
    });
  });
});
