import {
  buildTurnSummary,
  capSql,
  SQL_TRUNCATED_MARKER,
  TURN_SUMMARY_SQL_MAX_CHARS,
  turnSummaryFromMetadata,
} from '../turn-summary';
import type { PlanArtifact, StepResult } from '../../types';

const SQL =
  "SELECT c.category_name, SUM(oi.line_total) AS revenue FROM order_items oi JOIN products p ON p.product_id = oi.product_id " +
  "JOIN categories c ON c.category_id = p.category_id WHERE o.status = 'Completed' GROUP BY c.category_name";

function plan(overrides: Partial<PlanArtifact> = {}): PlanArtifact {
  return {
    complexity: 'analytical',
    intent: 'revenue by category',
    metrics: ['revenue'],
    dimensions: ['category'],
    timeWindow: '2024',
    filters: ["status = 'Completed'"],
    grain: 'per category',
    ambiguities: [{ question: 'Gross or net?', assumption: 'gross line total' }],
    acceptanceChecks: [],
    shouldClarify: false,
    clarificationQuestions: [],
    confidenceLevel: 'high',
    steps: [
      { id: 1, description: 'Revenue by category', strategy: 'sql', dependsOn: [], datasets: ['order_items', 'products', 'categories'], expectedOutput: '' },
    ],
    ...overrides,
  };
}

const stepResults: StepResult[] = [
  {
    stepId: 1,
    description: 'Revenue by category',
    strategy: 'sql',
    sqlResult: { rowCount: 5, columns: ['category_name', 'revenue'], data: 'category_name | revenue\nSECRET-ROW | 123' },
  },
];

describe('buildTurnSummary', () => {
  it('summarises a completed data turn from the final state', () => {
    const summary = buildTurnSummary({
      question: 'Revenue by category in 2024',
      plan: plan(),
      joinPlan: {
        relevantDatasets: [],
        joinPaths: [
          {
            datasets: ['order_items', 'products'],
            edges: [{ fromDataset: 'order_items', toDataset: 'products', fromColumns: ['product_id'], toColumns: ['product_id'], relationshipName: 'item_product' }],
          },
        ],
        notes: '',
      },
      querySpecs: [{ stepId: 1, description: '', fullSql: SQL, expectedColumns: [], notes: '', measureDatasets: [], groupByColumns: [] }],
      stepResults,
      dataLineage: { datasets: ['order_items', 'products', 'categories'], joins: [], timeWindow: '2024', filters: [], grain: 'per category', rowCount: 5 },
      metrics: [
        { name: 'revenue', expression: 'SUM(order_items.line_total)', matched: true, datasets: ['order_items'] },
        { name: 'margin', expression: 'SUM(x)', matched: false, datasets: ['other'] },
      ],
    });

    expect(summary).toEqual({
      version: 1,
      question: 'Revenue by category in 2024',
      route: 'analytical',
      followUpOf: null,
      datasets: ['order_items', 'products', 'categories'],
      relationshipsUsed: ['item_product'],
      metrics: ['revenue'],
      metricDefinitions: [{ name: 'revenue', expression: 'SUM(order_items.line_total)' }],
      filters: ["status = 'Completed'"],
      timeWindow: '2024',
      grain: 'per category',
      sql: [SQL],
      resultShape: { columns: ['category_name', 'revenue'], rowCount: 5 },
      assumptions: ['gross line total'],
    });
  });

  it('holds no result rows', () => {
    const summary = buildTurnSummary({ question: 'q', plan: plan(), stepResults, querySpecs: [{ stepId: 1, fullSql: SQL } as any] });
    expect(JSON.stringify(summary)).not.toContain('SECRET-ROW');
  });

  it('uses the repaired SQL when the step was repaired', () => {
    const summary = buildTurnSummary({
      question: 'q',
      plan: plan(),
      querySpecs: [{ stepId: 1, fullSql: 'SELECT broken' } as any],
      stepResults: [{ ...stepResults[0], repaired: true, originalSql: 'SELECT broken', repairedSql: 'SELECT fixed' }],
    });
    expect(summary!.sql).toEqual(['SELECT fixed']);
  });

  it('caps each SQL statement at 4,000 characters', () => {
    const long = 'SELECT ' + 'a_column, '.repeat(1000) + 'x FROM t';
    const summary = buildTurnSummary({ question: 'q', plan: plan(), stepResults, querySpecs: [{ stepId: 1, fullSql: long } as any] });
    expect(summary!.sql[0].length).toBe(TURN_SUMMARY_SQL_MAX_CHARS);
    expect(summary!.sql[0].endsWith(SQL_TRUNCATED_MARKER)).toBe(true);
    expect(capSql('SELECT 1')).toBe('SELECT 1');
  });

  it('records followUpOf from the plan', () => {
    const summary = buildTurnSummary({ question: 'q', plan: plan({ followUpOf: 'previous' }), stepResults, querySpecs: [{ stepId: 1, fullSql: SQL } as any] });
    expect(summary!.followUpOf).toBe('previous');
  });

  it('returns null for a conversational turn or a turn without data', () => {
    expect(buildTurnSummary({ question: 'q', plan: plan({ complexity: 'conversational', steps: [] }) })).toBeNull();
    expect(buildTurnSummary({ question: 'q' })).toBeNull();
    expect(buildTurnSummary({ question: 'q', plan: plan({ steps: [] }) })).toBeNull();
  });
});

describe('turnSummaryFromMetadata', () => {
  it('returns the stored summary', () => {
    const stored = buildTurnSummary({ question: 'stored q', plan: plan(), stepResults, querySpecs: [{ stepId: 1, fullSql: SQL } as any] });
    expect(turnSummaryFromMetadata({ turnSummary: stored }, 'other')).toEqual(stored);
  });

  it('rebuilds a summary from older metadata (plan, lineage, executor tool calls)', () => {
    const summary = turnSummaryFromMetadata(
      {
        plan: plan(),
        stepResults,
        dataLineage: { datasets: ['order_items'], joins: [], timeWindow: null, filters: [], grain: '', rowCount: 5 },
        toolCalls: [
          { phase: 'navigator', name: 'list_datasets', args: {} },
          { phase: 'executor', stepId: 1, name: 'query_database', args: { sql: `${SQL} LIMIT 10` }, result: 'Pilot OK: 5 rows' },
          { phase: 'executor', stepId: 1, name: 'query_database', args: { sql: SQL }, result: '5 rows' },
        ],
      },
      'Revenue by category',
    );
    expect(summary).toMatchObject({
      question: 'Revenue by category',
      datasets: ['order_items', 'products', 'categories'],
      sql: [SQL],
      filters: ["status = 'Completed'"],
      derived: true,
    });
  });

  it('returns null when the metadata holds no data turn', () => {
    expect(turnSummaryFromMetadata({ toolCalls: [] }, 'q')).toBeNull();
    expect(turnSummaryFromMetadata(null, 'q')).toBeNull();
    expect(turnSummaryFromMetadata('text', 'q')).toBeNull();
  });
});
