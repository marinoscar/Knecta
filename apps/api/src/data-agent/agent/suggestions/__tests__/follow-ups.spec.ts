import * as yaml from 'js-yaml';
import { buildOsiModel } from '../../../../benchmarks/packs/knecta-fixture/osi-model';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../../../common/schemas/settings.schema';
import type { Evidence } from '../../evidence/types';
import { buildFollowUps, MAX_FOLLOW_UPS, previousPeriod } from '../follow-ups';

/**
 * Follow-up questions (DA4.22, #356) on the benchmark fixture ontology: the
 * pack carries the fixture's dataset YAML, the evidence names what the
 * answer read. Built in code, no model call.
 */
const model = buildOsiModel().semantic_model[0];
const packDatasets = model.datasets.map((d) => ({ name: d.name, yaml: yaml.dump(d) }));

function evidence(overrides: Partial<Evidence> = {}): Evidence {
  return {
    concepts: [],
    path: [],
    mappings: [],
    metrics: [{ name: 'net_revenue', expression: 'SUM(...)', fingerprint: 'f', usage: 'verbatim' }],
    datasets: ['order_items', 'orders', 'products', 'categories'],
    columns: ['order_items.line_total', 'orders.status', 'categories.category_name'],
    joins: [],
    filters: [],
    timeWindow: '2024',
    grain: 'categories.category_name',
    queries: [{ queryId: 'step-1', sql: 'SELECT ...', engine: 'warehouse', rowCount: 3, truncated: false, executedAt: '2026-12-21T00:00:00.000Z' }],
    checks: [],
    caveats: [],
    source: 'parsed_sql',
    ...overrides,
  };
}

const resultData = {
  1: {
    columns: ['category_name', 'net_revenue'],
    rows: [['Electronics', 1200.5], ['Home & Kitchen', 800]],
    rowCount: 2,
    truncated: false,
  },
};

describe('follow-up questions on the fixture ontology (DA4.22)', () => {
  it('builds drill, compare and detail from the receipt and the pack', () => {
    const followUps = buildFollowUps({ evidence: evidence(), packDatasets, resultData, denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS });
    expect(followUps).toEqual([
      { text: 'Net revenue by product name for 2024', kind: 'drill' },
      { text: 'Net revenue by category name for 2023', kind: 'compare' },
      { text: 'Net revenue for category name "Electronics" by product name for 2024', kind: 'detail' },
    ]);
    expect(followUps.length).toBeLessThanOrEqual(MAX_FOLLOW_UPS);
  });

  it('every name in a follow-up comes from the receipt or the pack', () => {
    const followUps = buildFollowUps({ evidence: evidence(), packDatasets, resultData, denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS });
    const labels = new Set(model.datasets.flatMap((d) => (d.fields ?? []).map((f) => (f.label ?? f.name).toLowerCase())));
    for (const f of followUps) {
      const by = f.text.match(/ by ([a-z ]+?)(?: for |$)/)?.[1];
      if (by) expect(labels.has(by)).toBe(true);
      expect(f.text.startsWith('Net revenue')).toBe(true);
    }
  });

  it('a drill dimension only comes from a dataset the answer read', () => {
    const followUps = buildFollowUps({
      evidence: evidence({ datasets: ['order_items', 'orders'], grain: 'orders.status', timeWindow: null }),
      packDatasets,
      resultData: { 1: { columns: ['status', 'net_revenue'], rows: [['Completed', 10]], rowCount: 1, truncated: false } },
    });
    // orders has no dimension but status (the grain); order_items has none: no drill, no period: no compare
    expect(followUps).toEqual([{ text: 'Net revenue for order status "Completed"', kind: 'detail' }]);
  });

  it('omits compare without a resolved period, and detail for a single total', () => {
    const followUps = buildFollowUps({
      evidence: evidence({ timeWindow: 'last 30 days', grain: 'single total' }),
      packDatasets,
      resultData,
    });
    expect(followUps).toEqual([{ text: 'Net revenue by product name for last 30 days', kind: 'drill' }]);
  });

  it('never filters on a sensitive grouping field (deny patterns)', () => {
    const followUps = buildFollowUps({
      evidence: evidence({ datasets: ['order_items', 'orders', 'customers'], grain: 'customers.customer_name', timeWindow: null }),
      packDatasets,
      resultData: { 1: { columns: ['customer_name', 'net_revenue'], rows: [['Ada Lovelace', 10]], rowCount: 1, truncated: false } },
      denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS,
    });
    expect(followUps.map((f) => f.kind)).not.toContain('detail');
    expect(followUps.some((f) => f.text.includes('Ada'))).toBe(false);
    // customer_name is denied: the drill takes the next dimension of a dataset read (orders, then customers)
    expect(followUps).toEqual([{ text: 'Net revenue by order status', kind: 'drill' }]);
  });

  it('names the dataset of a field that is not of the measure, and prefers the display name of the business model (#856)', () => {
    const suppliers = { name: 'suppliers', yaml: 'name: suppliers\nfields:\n  - name: legal_name\n    dimension: { is_time: false }\n' };
    const lines = { name: 'cost_lines', yaml: 'name: cost_lines\nfields:\n  - name: amount\n  - name: play\n    dimension: { is_time: false }\n' };
    const input = {
      evidence: evidence({
        metrics: [{ name: 'actual_cost', expression: 'SUM(cost_lines.amount)', fingerprint: 'f', usage: 'verbatim' }],
        datasets: ['cost_lines', 'suppliers'],
        grain: 'suppliers.legal_name',
      }),
      packDatasets: [lines, suppliers],
      resultData: {},
    };
    expect(buildFollowUps(input).map((f) => f.text)).toEqual(['Actual cost by play for 2024', 'Actual cost by supplier legal name for 2023']);
    expect(buildFollowUps({ ...input, fieldNames: new Map([['suppliers.legal_name', 'Vendor']]) })[1].text).toBe('Actual cost by supplier vendor for 2023');
  });

  it('an answer with nothing to build from has none', () => {
    expect(buildFollowUps({ evidence: evidence({ metrics: [] }), packDatasets, resultData })).toEqual([]);
    expect(buildFollowUps({ evidence: evidence({ queries: [] }), packDatasets, resultData })).toEqual([]);
    expect(buildFollowUps({ evidence: null, packDatasets, resultData })).toEqual([]);
    expect(
      buildFollowUps({ evidence: evidence({ timeWindow: null, grain: null }), packDatasets: [], resultData: {} }),
    ).toEqual([]);
  });

  it('skips detail when the top value is missing, multi-line or the column is not in the result', () => {
    for (const rows of [[[null, 1]], [['a\nb', 1]], [['x'.repeat(81), 1]], []]) {
      const followUps = buildFollowUps({
        evidence: evidence(),
        packDatasets,
        resultData: { 1: { columns: ['category_name', 'net_revenue'], rows, rowCount: rows.length, truncated: false } },
      });
      expect(followUps.map((f) => f.kind)).toEqual(['drill', 'compare']);
    }
    const other = buildFollowUps({
      evidence: evidence(),
      packDatasets,
      resultData: { 1: { columns: ['cat', 'net_revenue'], rows: [['Electronics', 1]], rowCount: 1, truncated: false } },
    });
    expect(other.map((f) => f.kind)).toEqual(['drill', 'compare']);
  });

  it('prefers a metric applied as defined over an adapted one', () => {
    const followUps = buildFollowUps({
      evidence: evidence({
        metrics: [
          { name: 'gross_margin', expression: 'x', fingerprint: 'a', usage: 'adapted' },
          { name: 'units_sold', expression: 'y', fingerprint: 'b', usage: 'verbatim' },
        ],
      }),
      packDatasets,
      resultData,
    });
    expect(followUps[0].text.startsWith('Units sold')).toBe(true);
  });
});

describe('previousPeriod (DA4.22)', () => {
  it.each([
    ['2024', '2023'],
    ['calendar year 2024', 'calendar year 2023'],
    ['Q1 2024', 'Q4 2023'],
    ['Q3 of 2024', 'Q2 2024'],
    ['2024-Q2', 'Q1 2024'],
    ['March 2024', 'February 2024'],
    ['January 2024', 'December 2023'],
    ['2024-01-01 to 2024-12-31', '2023-01-01 to 2023-12-31'],
    ['2024-04-01 to 2024-06-30', '2024-01-01 to 2024-03-31'],
    ['2024-03-10 to 2024-03-16', '2024-03-03 to 2024-03-09'],
  ])('%s → %s', (window, previous) => {
    expect(previousPeriod(window)).toBe(previous);
  });

  it.each([null, '', 'last 30 days', 'since 2023', 'year to date', 'all time', '2023 and 2024', 'month 3 of 2024', '2024-12-31 to 2024-01-01'])(
    'no resolved period for %p',
    (window) => {
      expect(previousPeriod(window as string | null)).toBeNull();
    },
  );
});
