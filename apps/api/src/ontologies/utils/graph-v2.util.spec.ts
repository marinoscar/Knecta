import { buildSemanticContextSection } from '../../data-agent/agent/prompts/metrics.prompt';
import { exportToOssie03 } from '../../semantic-models/agent/osi/ossie-03/export-0.3';
import {
  expressionsByDialect,
  extractSynonyms,
  flattenAiContext,
  osiDialectForDatabaseType,
  pickExpression,
  resolveMetricDatasets,
} from './graph-v2.util';
import type { OSIDataset } from '../../semantic-models/agent/osi/types';

const field = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL' as const, expression: name }] } });

const datasets: OSIDataset[] = [
  { name: 'orders', source: 'db.public.orders', fields: [field('id'), field('amount'), field('customer_id')] },
  { name: 'customers', source: 'db.public.customers', fields: [field('id'), field('region')] },
  { name: 'eu_orders', source: 'db.eu.orders', fields: [field('id'), field('vat')] },
];

describe('graph-v2.util', () => {
  describe('flattenAiContext', () => {
    it('returns a string as is', () => {
      expect(flattenAiContext('  Use net values. ')).toBe('Use net values.');
    });
    it('joins instructions and examples, leaves out synonyms and sample data', () => {
      expect(
        flattenAiContext({ instructions: 'Net only.', examples: ['a', ' ', 'b'], synonyms: ['x'], sample_data: [1] }),
      ).toBe('Net only.\n\nExamples:\n- a\n- b');
    });
    it('returns empty for missing values', () => {
      expect(flattenAiContext(undefined)).toBe('');
      expect(flattenAiContext(null)).toBe('');
      expect(flattenAiContext({})).toBe('');
    });
  });

  describe('extractSynonyms', () => {
    it('reads synonyms from an object', () => {
      expect(extractSynonyms({ synonyms: ['revenue', '', ' sales '] })).toEqual(['revenue', 'sales']);
    });
    it('returns [] for a string or nothing', () => {
      expect(extractSynonyms('text')).toEqual([]);
      expect(extractSynonyms(undefined)).toEqual([]);
    });
  });

  describe('expressionsByDialect / pickExpression / osiDialectForDatabaseType', () => {
    const exprs = expressionsByDialect({
      dialects: [
        { dialect: 'ANSI_SQL', expression: 'SUM(a)' },
        { dialect: 'SNOWFLAKE', expression: 'SUM(A)' },
        { dialect: 'ANSI_SQL', expression: 'ignored' },
      ],
    });
    it('maps dialects, first wins', () => {
      expect(exprs).toEqual({ ANSI_SQL: 'SUM(a)', SNOWFLAKE: 'SUM(A)' });
    });
    it('picks the dialect, then ANSI_SQL, then the first', () => {
      expect(pickExpression(exprs, 'SNOWFLAKE')).toBe('SUM(A)');
      expect(pickExpression(exprs, 'DATABRICKS')).toBe('SUM(a)');
      expect(pickExpression({ TABLEAU: 'x' }, 'ANSI_SQL')).toBe('x');
      expect(pickExpression({}, 'ANSI_SQL')).toBe('');
    });
    it('maps database types', () => {
      expect(osiDialectForDatabaseType('snowflake')).toBe('SNOWFLAKE');
      expect(osiDialectForDatabaseType('databricks')).toBe('DATABRICKS');
      expect(osiDialectForDatabaseType('postgresql')).toBe('ANSI_SQL');
      expect(osiDialectForDatabaseType('DuckDB')).toBe('ANSI_SQL');
      expect(osiDialectForDatabaseType(undefined)).toBe('ANSI_SQL');
    });
  });

  describe('resolveMetricDatasets', () => {
    it('resolves schema.table.column references', () => {
      expect(resolveMetricDatasets(['SUM(public.orders.amount)'], datasets)).toEqual(['orders']);
    });
    it('resolves dataset.field and full source references, case and quotes ignored', () => {
      expect(resolveMetricDatasets(['COUNT(DISTINCT "Customers"."region")'], datasets)).toEqual(['customers']);
      expect(resolveMetricDatasets(['SUM(db.eu.orders.vat)'], datasets)).toEqual(['eu_orders']);
    });
    it('prefers an exact dataset name over a source suffix', () => {
      // "orders" is a dataset name AND the table of eu_orders' source
      expect(resolveMetricDatasets(['COUNT(orders.id)'], datasets)).toEqual(['orders']);
    });
    it('ignores an ambiguous source suffix', () => {
      const twoSchemas: OSIDataset[] = [
        { name: 'us_sales', source: 'db.us.sales', fields: [field('amt')] },
        { name: 'eu_sales', source: 'db.eu.sales', fields: [field('amt')] },
      ];
      expect(resolveMetricDatasets(['SUM(sales.amt)'], twoSchemas)).toEqual([]);
      expect(resolveMetricDatasets(['SUM(eu.sales.amt)'], twoSchemas)).toEqual(['eu_sales']);
    });
    it('resolves unambiguous bare field names but not ambiguous ones or function names', () => {
      expect(resolveMetricDatasets(['SUM(amount)'], datasets)).toEqual(['orders']);
      expect(resolveMetricDatasets(['COUNT(id)'], datasets)).toEqual([]);
      expect(resolveMetricDatasets(['region(1)'], datasets)).toEqual([]);
    });
    it('resolves several datasets in model order', () => {
      expect(
        resolveMetricDatasets(['SUM(public.orders.amount) / COUNT(DISTINCT public.customers.region)'], datasets),
      ).toEqual(['orders', 'customers']);
    });
    it('returns [] when nothing matches', () => {
      expect(resolveMetricDatasets(['SUM(unknown_col)', ''], datasets)).toEqual([]);
    });
  });
});

describe('a stored FILTER metric when it is read (#563)', () => {
  const FILTERED = "SUM(orders.amount) FILTER (WHERE orders.status = 'paid')";
  const PORTABLE = "SUM(CASE WHEN orders.status = 'paid' THEN orders.amount END)";

  it('pickExpression returns the portable form and leaves what is stored', () => {
    for (const dialect of ['SNOWFLAKE', 'ANSI_SQL', 'DATABRICKS']) {
      const stored = { ANSI_SQL: FILTERED, SNOWFLAKE: FILTERED };
      expect(pickExpression(stored, dialect)).toBe(PORTABLE);
      expect(stored).toEqual({ ANSI_SQL: FILTERED, SNOWFLAKE: FILTERED });
    }
  });

  it('the metrics prompt section has no FILTER', () => {
    const metric = { name: 'paid_revenue', description: '', expressions: { ANSI_SQL: FILTERED }, synonyms: [], aiContext: '', datasets: ['orders'], unresolved: false };
    for (const mode of ['any', 'all'] as const) {
      const text = buildSemanticContextSection({ metrics: [metric], modelContext: null }, ['orders'], 'snowflake', mode);
      expect(text).toContain(PORTABLE);
      expect(text).not.toMatch(/FILTER \(/);
    }
    expect(metric.expressions.ANSI_SQL).toBe(FILTERED);
  });

  it('an export keeps the stored text', () => {
    const doc = {
      semantic_model: [
        {
          name: 'shop',
          datasets: [{ name: 'orders', source: 'db.public.orders', fields: [] }],
          metrics: [{ name: 'paid_revenue', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: FILTERED }] } }],
        },
      ],
    };
    const before = JSON.stringify(doc);
    expect(JSON.stringify(exportToOssie03(doc).document)).toContain(FILTERED);
    expect(JSON.stringify(doc)).toBe(before);
  });
});
