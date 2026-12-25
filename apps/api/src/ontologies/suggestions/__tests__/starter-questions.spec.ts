import { buildOsiModel } from '../../../benchmarks/packs/knecta-fixture/osi-model';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../../common/schemas/settings.schema';
import { buildStarterQuestions, MAX_STARTER_QUESTIONS, modelParts, templateQuestions } from '../starter-questions';
import { compileDenyPatterns } from '../../value-index/deny-patterns';
import { dimensionFields, firstDimensionOfMetric, humanize, metricDatasets, questionLabel } from '../dimensions';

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

  describe('names of dimensions (#856)', () => {
    const metric = (name: string, expression: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] } });
    const declared = (name: string, label?: string) => ({ name, ...(label ? { label } : {}), dimension: { is_time: false } });
    const model = {
      datasets: [
        { name: 'cost_lines', source: 'db.s.cost_lines', fields: [{ name: 'amount' }, { name: 'supplier_id' }] },
        { name: 'suppliers', source: 'db.s.suppliers', fields: [{ name: 'supplier_id' }, declared('legal_name')] },
        { name: 'wells', source: 'db.s.wells', fields: [{ name: 'depth' }, declared('play')] },
        { name: 'orders', source: 'db.s.orders', fields: [{ name: 'total' }, declared('status')] },
      ],
      relationships: [{ name: 'lines_supplier', from: 'cost_lines', to: 'suppliers', from_columns: ['supplier_id'], to_columns: ['supplier_id'] }],
      metrics: [
        metric('actual_cost_net_share', 'SUM(cost_lines.amount)'),
        metric('average_depth', 'AVG(wells.depth)'),
        metric('order_total', 'SUM(orders.total)'),
      ],
    } as any;

    it('names the dataset of a generic field and of a field of another dataset; a specific label is unchanged', () => {
      expect(templateQuestions(model)).toEqual([
        'Actual cost net share by supplier legal name',
        'Average depth by play',
        'Order total by order status',
      ]);
    });

    it("prefers the business model's display name", () => {
      const names = new Map([['suppliers.legal_name', 'Registered name'], ['wells.play', 'Geological play']]);
      expect(templateQuestions(model, [], names).slice(0, 2)).toEqual([
        'Actual cost net share by supplier registered name',
        'Average depth by geological play',
      ]);
    });

    it.each([
      // dataset, field, label, of another dataset, result
      ['products', 'product_name', undefined, true, 'product name'],
      ['product_categories', 'name', undefined, false, 'product category name'],
      ['order_items', 'item_status', undefined, true, 'order item status'],
      ['dim_suppliers', 'name', undefined, false, 'supplier name'],
      ['suppliers', 'nm', 'Trade name', true, 'supplier trade name'],
      ['suppliers', 'supplier', undefined, true, 'supplier'],
      ['stores', 'region', undefined, false, 'region'],
      ['stores', 'region', undefined, true, 'store region'],
      ['stores', 'category_group', undefined, false, 'store category group'],
      ['addresses', 'type', undefined, false, 'address type'],
    ])('%s.%s (label %s, other dataset %s) reads "%s"', (name, field, label, otherDataset, expected) => {
      expect(questionLabel({ name }, { name: field, label }, { otherDataset })).toBe(expected);
    });

    it("uses the dataset's own label", () => {
      expect(questionLabel({ name: 'VND01', label: 'Vendors' } as any, { name: 'status' })).toBe('vendor status');
    });
  });

  it('never takes a key or a time field as a dimension', () => {
    const orders = parts.datasets.find((d) => d.name === 'orders')!;
    const fields = dimensionFields(orders).map((d) => d.field);
    expect(fields).toEqual(['status']);
    const dates = parts.datasets.find((d) => d.name === 'dim_date')!;
    expect(dimensionFields(dates).map((d) => d.field)).toEqual(['month_name', 'day_name']);
  });
});
