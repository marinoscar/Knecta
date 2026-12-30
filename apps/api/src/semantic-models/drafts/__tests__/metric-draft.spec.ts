import { shopModel, field, expr } from '../../elements/__tests__/fixtures';
import { knectaValue } from '../../agent/osi/knecta-extensions';
import { finalizeMetricDraft, metricFormState, metricPromptScope, type MetricDraftContext } from '../metric-draft';
import { buildMetricDraftPrompt } from '../prompts/metric-draft.prompt';

const metric = (extra: Record<string, unknown> = {}) => ({
  name: 'Average Order Value',
  expression: 'SUM(orders.amount) / NULLIF(COUNT(DISTINCT orders.order_id), 0)',
  description: 'Revenue per order.',
  question: 'What is an average order worth?',
  datasets: ['orders'],
  synonyms: ['AOV'],
  label: 'Average order value',
  ...extra,
});
const ctx = (extra: Partial<MetricDraftContext> = {}): MetricDraftContext => ({ doc: shopModel(), form: null, takenNames: [], ...extra });

describe('metric draft (SMA.4)', () => {
  it('reads the form state, with empty members for a new metric', () => {
    expect(metricFormState(null, 'postgresql')).toEqual({ name: '', label: '', expression: '', description: '', question: '', synonyms: [] });
    expect(
      metricFormState({ name: 'm', expression: expr('SUM(orders.amount)'), ai_context: { examples: ['Q?'], synonyms: ['s'] } }, 'postgresql'),
    ).toMatchObject({ name: 'm', expression: 'SUM(orders.amount)', question: 'Q?', synonyms: ['s'] });
  });

  it('narrows to a chosen dataset and its neighbours, by source column name', () => {
    const doc = shopModel();
    doc.semantic_model[0].datasets[1].fields[2] = field('revenue', { expression: expr('amount') });
    const scope = metricPromptScope(doc, { dataset: 'orders', request: '', budget: 100_000 });
    expect(scope.datasets.map((d) => d.name)).toEqual(['customers', 'orders']);
    expect(scope.datasets[1].fields.map((f) => f.name)).toContain('amount');
    expect(scope.relationships).toEqual([{ from: 'orders', to: 'customers', fromColumns: ['customer_id'], toColumns: ['customer_id'] }]);
    expect(scope.omitted).toEqual([]);
  });

  it('keeps the datasets the request names when they do not fit, and lists the rest', () => {
    const tiny = metricPromptScope(shopModel(), { dataset: 'orders', request: 'x', budget: 0 });
    expect(tiny.datasets.map((d) => d.name)).toEqual(['orders']);
    expect(tiny.relationships).toEqual([]);
    expect(tiny.omitted).toEqual(['customers']);
    const size = Math.ceil(JSON.stringify(metricPromptScope(shopModel(), { dataset: null, request: '', budget: 100_000 }).datasets[2]).length / 3);
    const ranked = metricPromptScope(shopModel(), { dataset: null, request: 'count the notes', budget: size });
    expect(ranked.datasets.map((d) => d.name)).toEqual(['notes']);
    expect(ranked.omitted).toEqual(['customers', 'orders']);
  });

  it('builds a metric with a free snake_case name, label, question and synonyms', () => {
    const { drafts, dropped } = finalizeMetricDraft({ metrics: [metric()] }, ctx({ takenNames: ['average_order_value'] }))!;
    expect(dropped).toEqual([]);
    expect(drafts[0].fragment).toMatchObject({
      name: 'average_order_value_2',
      description: 'Revenue per order.',
      ai_context: { synonyms: ['AOV'], examples: ['What is an average order worth?'] },
    });
    expect(knectaValue(drafts[0].fragment, 'label')).toBe('Average order value');
    expect(drafts[0].reason).toBe('Uses orders. Not checked on the data yet.');
  });

  it('keeps the name, other keys, examples and label of the form', () => {
    const form = {
      name: 'My Metric',
      custom_key: 1,
      ai_context: { examples: ['old question', 'second example'], synonyms: ['mine'] },
      custom_extensions: [{ vendor_name: 'KNECTA', data: JSON.stringify({ knecta: { label: 'My label' } }) }],
    };
    const before = JSON.stringify(form);
    const { drafts } = finalizeMetricDraft({ metrics: [metric({ label: null })] }, ctx({ form }))!;
    const f = drafts[0].fragment;
    expect(f.name).toBe('My Metric');
    expect(f.custom_key).toBe(1);
    expect(f.ai_context).toMatchObject({ examples: ['What is an average order worth?', 'second example'], synonyms: ['mine', 'AOV'] });
    expect(knectaValue(f, 'label')).toBe('My label');
    expect(JSON.stringify(form)).toBe(before);
  });

  it('drops a missing column, a missing dataset and a formula that does not parse', () => {
    for (const [expression, what] of [
      ['SUM(orders.ghost)', 'orders.ghost'],
      ['SUM(returns.amount)', 'returns.amount'],
    ]) {
      expect(finalizeMetricDraft({ metrics: [metric({ expression })] }, ctx())).toEqual({
        drafts: [],
        dropped: [{ what, reason: 'No dataset has this column' }],
      });
    }
    expect(finalizeMetricDraft({ metrics: [metric({ expression: 'SUM(((' })] }, ctx())!.dropped).toEqual([
      { what: 'average_order_value', reason: 'Its formula could not be read' },
    ]);
  });

  it('reports no metric, an unreadable item, and null for no list', () => {
    expect(finalizeMetricDraft({ metrics: [] }, ctx())).toEqual({
      drafts: [],
      dropped: [{ what: 'metric', reason: 'The data of the model does not answer the request' }],
    });
    expect(finalizeMetricDraft({ metrics: [{ name: 'x' }] }, ctx())!.dropped[0].reason).toBe('The answer for it could not be read');
    expect(finalizeMetricDraft('text', ctx())).toBeNull();
  });
});

describe('metric draft prompt (SMA.4)', () => {
  const scope = metricPromptScope(shopModel(), { dataset: null, request: '', budget: 100_000 });
  const params = {
    modelName: 'shop',
    engine: 'PostgreSQL',
    datasets: scope.datasets,
    relationships: scope.relationships,
    mode: 'grounded' as const,
    context: null,
    request: 'Share of orders that were returned',
    dataset: null,
    form: metricFormState(null, 'postgresql'),
  };

  it('asks for the one measure of the request', () => {
    const text = buildMetricDraftPrompt(params);
    expect(text).toContain('A person asks for one metric: Share of orders that were returned');
    expect(text).toContain('"label"');
    expect(text).not.toContain('The metric as it stands in the editor');
    expect(text).not.toContain('Base the metric on the dataset');
    expect(text).not.toContain('Plausible business terms');
  });

  it('asks for a better version of the form, with context, dataset and creative terms', () => {
    const text = buildMetricDraftPrompt({
      ...params,
      request: '',
      context: 'CTX-TEXT',
      dataset: 'orders',
      mode: 'creative',
      form: metricFormState({ name: 'total', expression: expr('SUM(orders.amount)'), description: 'DESC-TEXT' }, 'postgresql'),
    });
    for (const part of ['better version', 'CTX-TEXT', '- name: total', '- expression: SUM(orders.amount)', 'DESC-TEXT', 'Base the metric on the dataset orders', 'Plausible business terms']) {
      expect(text).toContain(part);
    }
  });
});

describe('the number format of a metric draft (NF.6)', () => {
  const usd = { kind: 'amount', decimals: 2, currency: 'USD', percent_scale: null, unit: null };
  const draftOf = (extra: Partial<MetricDraftContext>) =>
    finalizeMetricDraft({ metrics: [metric({ number_format: usd })] }, ctx(extra))!.drafts[0].fragment;

  it('is cleaned as in generation, the currency only when stated', () => {
    expect(knectaValue(draftOf({ context: 'Amounts are in US dollars' }), 'number_format')).toEqual({ kind: 'amount', decimals: 2, currency: 'USD' });
    expect(knectaValue(draftOf({}), 'number_format')).toEqual({ kind: 'amount', decimals: 2 });
  });

  it('never replaces the format of the form', () => {
    const own = { kind: 'number', decimals: 1 };
    const form = { name: 'm', custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { number_format: own } }) }] };
    expect(knectaValue(draftOf({ form }), 'number_format')).toEqual(own);
  });
});
