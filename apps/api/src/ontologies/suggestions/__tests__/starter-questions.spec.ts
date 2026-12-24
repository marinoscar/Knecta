import { buildOsiModel } from '../../../benchmarks/packs/knecta-fixture/osi-model';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../../common/schemas/settings.schema';
import { buildStarterQuestions, MAX_STARTER_QUESTIONS, modelParts, templateQuestions } from '../starter-questions';
import { compileDenyPatterns } from '../../value-index/deny-patterns';
import { dimensionFields, firstDimensionOfMetric, humanize, metricDatasets } from '../dimensions';

/**
 * Starter questions (DA4.22, #356) on the benchmark fixture ontology
 * (apps/api/src/benchmarks/packs/knecta-fixture): built in code, never a
 * value of a field.
 */
describe('starter questions on the fixture ontology (DA4.22)', () => {
  const parts = modelParts(buildOsiModel());

  it('reads the fixture model', () => {
    expect(parts.datasets.length).toBe(13);
    expect(parts.metrics.map((m) => m.name)).toContain('gross_revenue');
    expect(parts.relationships.length).toBeGreaterThan(0);
  });

  it('builds "{metric} by {dimension}" with business labels and the default deny patterns', () => {
    expect(templateQuestions(parts, DEFAULT_VALUE_INDEX_DENY_PATTERNS)).toEqual([
      'Gross revenue by product name',
      'Net revenue by store name',
      'Order count by store name',
      'Units sold by product name',
      'Average order value by store name',
      'Gross margin by product name',
      'Units on hand by product name',
    ]);
  });

  it('a deny pattern keeps a sensitive field out (a person\'s name)', () => {
    const open = templateQuestions(parts, []);
    expect(open).toContain('Net revenue by customer name');
    const denied = templateQuestions(parts, DEFAULT_VALUE_INDEX_DENY_PATTERNS);
    expect(denied.some((q) => /customer name|employee name/.test(q))).toBe(false);
  });

  it('never holds a value of the fixture data (only names and labels of the model)', () => {
    const labels = new Set<string>();
    for (const d of parts.datasets) for (const f of d.fields ?? []) labels.add(humanize(f.label ?? f.name));
    for (const m of parts.metrics) labels.add(humanize(m.name));
    for (const q of templateQuestions(parts, DEFAULT_VALUE_INDEX_DENY_PATTERNS)) {
      const [metric, dim] = q.toLowerCase().split(' by ');
      expect(labels.has(metric)).toBe(true);
      expect(labels.has(dim)).toBe(true);
    }
  });

  it('verified questions first, then templates, at most 6, duplicates dropped', () => {
    const templates = templateQuestions(parts, DEFAULT_VALUE_INDEX_DENY_PATTERNS);
    const questions = buildStarterQuestions({
      verifiedQuestions: ['Gross sales by region of the store that sold them', '  gross revenue by product name? '],
      templates,
    });
    expect(questions).toHaveLength(MAX_STARTER_QUESTIONS);
    expect(questions[0]).toEqual({ text: 'Gross sales by region of the store that sold them', source: 'verified_query' });
    expect(questions[1]).toEqual({ text: 'gross revenue by product name?', source: 'verified_query' });
    // The template equal to a verified question is dropped
    expect(questions.slice(2).map((q) => q.source)).toEqual(['template', 'template', 'template', 'template']);
    expect(questions.slice(2).map((q) => q.text)).toEqual(templates.slice(1, 5));
  });

  it('six verified questions leave no room for a template; none at all gives none', () => {
    const verified = Array.from({ length: 8 }, (_, i) => `Question ${i}`);
    const six = buildStarterQuestions({ verifiedQuestions: verified, templates: ['T'] });
    expect(six.map((q) => q.source)).toEqual(Array(6).fill('verified_query'));
    expect(buildStarterQuestions({ verifiedQuestions: [], templates: [] })).toEqual([]);
  });

  it('a model without metrics or a malformed model gives no template', () => {
    expect(templateQuestions(modelParts({ semantic_model: [{ name: 'x', datasets: parts.datasets }] }))).toEqual([]);
    expect(templateQuestions(modelParts(null))).toEqual([]);
    expect(templateQuestions(modelParts({ semantic_model: 'nope' }))).toEqual([]);
  });

  it('finds the datasets of a metric and its first dimension', () => {
    const names = parts.datasets.map((d) => d.name);
    expect(metricDatasets("SUM(CASE WHEN orders.status <> 'Cancelled' THEN order_items.line_total ELSE 0 END)", names)).toEqual([
      'orders',
      'order_items',
    ]);
    const gross = parts.metrics.find((m) => m.name === 'gross_revenue')!;
    expect(firstDimensionOfMetric(gross, parts.datasets, parts.relationships)).toMatchObject({ dataset: 'products', field: 'product_name' });
  });

  it('nor a sensitive field named with a space or a hyphen (#738)', () => {
    const fields = ['Full Name', 'E-Mail', 'Order Status'].map((name) => ({ name, dimension: { is_time: false } })) as any;
    const deny = compileDenyPatterns(DEFAULT_VALUE_INDEX_DENY_PATTERNS);
    expect(dimensionFields({ name: 'people', fields }, deny).map((d) => d.field)).toEqual(['Order Status']);
  });

  it('never takes a key or a time field as a dimension', () => {
    const orders = parts.datasets.find((d) => d.name === 'orders')!;
    const fields = dimensionFields(orders).map((d) => d.field);
    expect(fields).toEqual(['status']);
    const dates = parts.datasets.find((d) => d.name === 'dim_date')!;
    expect(dimensionFields(dates).map((d) => d.field)).toEqual(['month_name', 'day_name']);
  });
});
