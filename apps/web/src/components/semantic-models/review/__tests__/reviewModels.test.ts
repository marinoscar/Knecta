import { describe, it, expect } from 'vitest';
import { reasonSentence, reviewChip, REASON_SENTENCES } from '../reasonSentences';
import { formatValue, metricChecks, metricDryRun, metricEvidenceText, metricVerdictSentence } from '../metricEvidence';
import { applyMetricEdit, findMetric, metricEditValues } from '../metricDocument';

describe('reason sentences (one map for every review tab)', () => {
  it('gives the plain sentence of a code, with the values it names', () => {
    expect(reasonSentence('aggregates_key')).toBe('It sums a key. The total has no meaning.');
    expect(reasonSentence('duplicate', { other: 'order_count' })).toBe('Same expression as order_count.');
    expect(reasonSentence('plain_aggregate', { field: 'orders.tax_amount' })).toBe(
      'A plain sum of one column. Kept as the default aggregation of orders.tax_amount instead of a metric.',
    );
    // relationship codes of SMQ.13 live in the same map
    expect(REASON_SENTENCES.no_better_than_chance).toBeDefined();
  });

  it('never hides an unknown code, and gives nothing for no code', () => {
    expect(reasonSentence('brand_new_code')).toBe('Reason: Brand new code.');
    expect(reasonSentence(null)).toBeNull();
  });

  it('names the review status a reviewer reads', () => {
    expect(reviewChip('rejected', 'failed').label).toBe('Rejected by checks');
    expect(reviewChip('rejected', 'passed').label).toBe('Rejected');
    expect(reviewChip('needs_review', 'passed').label).toBe('Needs review');
    expect(reviewChip('accepted', 'not_checked').label).toBe('Accepted');
  });
});

describe('metric evidence', () => {
  const passed = {
    reasonCode: null,
    checkStatus: 'passed' as const,
    evidence: {
      checks: [
        { check: 'not_duplicate', status: 'passed' },
        { check: 'parses', status: 'passed' },
        { check: 'columns_exist', status: 'passed' },
      ],
      dryRun: { status: 'passed', value: 4821330.5 },
    },
  };

  it('reads checks in reading order, from a list or an object', () => {
    expect(metricChecks(passed.evidence).map((c) => c.label)).toEqual(['SQL parses', 'Every column exists', 'Not a duplicate']);
    const fromObject = metricChecks({ checks: { not_key: { status: 'failed', reasonCode: 'aggregates_key' }, parses: 'passed', odd_one: 'weird' } });
    expect(fromObject.map((c) => [c.id, c.status])).toEqual([
      ['parses', 'passed'],
      ['not_key', 'failed'],
      ['odd_one', 'not_checked'],
    ]);
  });

  it('summarises a passed metric with the dry-run value', () => {
    expect(metricEvidenceText(passed)).toBe('Passed 3 of 3 checks. Returned 4,821,330.5');
    expect(metricDryRun(passed.evidence)).toEqual({ status: 'passed', value: 4821330.5, reasonCode: null });
    expect(formatValue('0.047')).toBe('0.047');
    expect(formatValue(null)).toBe('No value');
  });

  it('gives the reason sentence of a failed metric, from the row or its first failed check', () => {
    expect(metricEvidenceText({ reasonCode: 'aggregates_code', checkStatus: 'failed', evidence: {} })).toBe('It averages a code. The average has no meaning.');
    expect(
      metricEvidenceText({ reasonCode: null, checkStatus: 'failed', evidence: { checks: [{ check: 'not_duplicate', status: 'failed', reasonCode: 'duplicate' }], duplicateOf: 'order_count' } }),
    ).toBe('Same expression as order_count.');
  });

  it('never reads an inconclusive or unchecked metric as passed', () => {
    expect(metricVerdictSentence({ reasonCode: null, checkStatus: 'inconclusive', evidence: { dryRun: { status: 'inconclusive', reasonCode: 'query_failed' } } })).toBe(
      'A check could not run. A query on the warehouse failed, so the check could not run.',
    );
    expect(metricEvidenceText({ reasonCode: null, checkStatus: 'not_checked', evidence: {} })).toBe('Not checked yet.');
    expect(metricEvidenceText({ reasonCode: null, checkStatus: 'not_checked', evidence: null })).toBe('Not checked yet.');
  });
});

describe('metric document edits', () => {
  const doc = () => ({
    version: '0.1.1',
    semantic_model: [
      {
        name: 'shop',
        datasets: [{ name: 'orders', source: 'db.orders', metrics: [{ name: 'avg_amount', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'AVG(amount)' }] } }] }],
        metrics: [
          {
            name: 'total_revenue',
            expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(orders.amount)' }] },
            description: 'Revenue',
            ai_context: { synonyms: ['sales'], examples: ['What was revenue?', 'Revenue by month'], instructions: 'Gross' },
          },
        ],
      },
    ],
  });

  it('finds model and dataset metrics by element key', () => {
    expect(findMetric(doc(), 'total_revenue')?.description).toBe('Revenue');
    expect(findMetric(doc(), 'orders::avg_amount')?.name).toBe('avg_amount');
    expect(findMetric(doc(), 'orders::missing')).toBeNull();
    expect(metricEditValues(findMetric(doc(), 'total_revenue'), 'x')).toEqual({
      name: 'total_revenue',
      expression: 'SUM(orders.amount)',
      description: 'Revenue',
      question: 'What was revenue?',
      synonyms: ['sales'],
    });
  });

  it('writes the edit into a copy and keeps every other property', () => {
    const original = doc();
    const next = applyMetricEdit(original, 'total_revenue', {
      name: 'net_revenue',
      expression: 'SUM(orders.amount) - SUM(orders.refund)',
      description: '',
      question: 'What was net revenue last quarter?',
      synonyms: ['net sales', ' '],
    });
    const m = next.semantic_model[0].metrics[0];
    expect(m).toEqual({
      name: 'net_revenue',
      expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(orders.amount) - SUM(orders.refund)' }] },
      ai_context: { synonyms: ['net sales'], examples: ['What was net revenue last quarter?', 'Revenue by month'], instructions: 'Gross' },
    });
    expect(original.semantic_model[0].metrics[0].name).toBe('total_revenue');

    const ds = applyMetricEdit(original, 'orders::avg_amount', { name: 'avg_amount', expression: 'AVG(orders.amount)', description: 'Mean', question: 'How big is an order?', synonyms: [] });
    expect(ds.semantic_model[0].datasets[0].metrics[0]).toMatchObject({ description: 'Mean', ai_context: { examples: ['How big is an order?'] } });
    expect(() => applyMetricEdit(original, 'nope', { name: 'a', expression: 'b', description: '', question: '', synonyms: [] })).toThrow();
  });
});
