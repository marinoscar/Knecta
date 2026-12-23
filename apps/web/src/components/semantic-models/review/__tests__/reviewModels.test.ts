import { describe, it, expect } from 'vitest';
import { reasonSentence, reviewChip, REASON_SENTENCES } from '../reasonSentences';
import { dryRunText, metricChecks, metricDoesNotRun, metricDryRun, metricEvidenceText, metricReasonParams, metricVerdictSentence } from '../metricEvidence';
import { applyMetricEdit, findMetric, metricEditValues } from '../metricDocument';

describe('reason sentences (one map for every review tab)', () => {
  it('gives the plain sentence of a code, with the values it names', () => {
    expect(reasonSentence('aggregates_key')).toBe('It sums a key. The total has no meaning.');
    expect(reasonSentence('duplicate', { other: 'order_count' })).toBe('Same expression as order_count.');
    expect(reasonSentence('plain_aggregate', { field: 'orders.tax_amount', aggregation: 'sum' })).toBe(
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

describe('metric evidence (the shape check_metrics writes)', () => {
  const ALL_PASSED = {
    parses: 'passed',
    columns_exist: 'passed',
    join_path: 'passed',
    not_key: 'passed',
    not_code: 'passed',
    not_plain_aggregate: 'passed',
    not_duplicate: 'passed',
    dry_run: 'passed',
  };
  const passed = {
    reasonCode: null,
    checkStatus: 'passed' as const,
    evidence: { checks: ALL_PASSED, datasetsUsed: ['orders'], dryRun: { outcome: 'passed', rows: 1, ms: 42 } },
  };

  it('reads the check record in reading order, not_run as not checked', () => {
    const checks = metricChecks({ checks: { ...ALL_PASSED, not_key: 'failed', not_code: 'passed', not_plain_aggregate: 'passed', not_duplicate: 'passed', dry_run: 'not_run' } });
    expect(checks.map((c) => c.id)).toEqual(['parses', 'columns_exist', 'join_path', 'not_key', 'not_code', 'not_plain_aggregate', 'not_duplicate', 'dry_run']);
    expect(checks.find((c) => c.id === 'not_key')).toMatchObject({ status: 'failed', reasonCode: 'aggregates_key', label: 'Not a sum or average of a key' });
    expect(checks.find((c) => c.id === 'dry_run')).toMatchObject({ status: 'not_checked', reasonCode: null });
  });

  it('still reads the older list form, and an unknown status as not checked', () => {
    const fromList = metricChecks({ checks: [{ check: 'not_duplicate', status: 'passed' }, { check: 'parses', status: 'passed' }, { check: 'odd_one', status: 'weird' }] });
    expect(fromList.map((c) => [c.id, c.status])).toEqual([
      ['parses', 'passed'],
      ['not_duplicate', 'passed'],
      ['odd_one', 'not_checked'],
    ]);
  });

  it('summarises a passed metric with its dry run, never a value', () => {
    expect(metricEvidenceText(passed)).toBe('Passed 8 of 8 checks. Dry run returned one value.');
    const dry = metricDryRun(passed.evidence)!;
    expect(dry).toEqual({ status: 'passed', reasonCode: null, rows: 1, ms: 42 });
    expect(dryRunText(dry)).toBe('Returned one value in 42 ms');
    expect(dryRunText({ status: 'passed', reasonCode: null, rows: null, ms: null })).toBe('Returned one value');
  });

  it('maps dry-run reasons to reason codes', () => {
    expect(metricDryRun({ dryRun: { outcome: 'failed', reason: 'no_rows', rows: 0 } })?.reasonCode).toBe('returns_null');
    expect(metricDryRun({ dryRun: { outcome: 'failed', reason: 'query_failed', stage: 'execute' } })?.reasonCode).toBe('dry_run_failed');
    expect(metricDryRun({ dryRun: { outcome: 'inconclusive', reason: 'dry_run_disabled' } })?.reasonCode).toBe('dry_run_disabled');
    expect(metricChecks({ checks: { dry_run: 'failed' }, dryRun: { outcome: 'failed', reason: 'returns_null', rows: 1 } })[0].reasonCode).toBe('returns_null');
  });

  it('names the field, basis and datasets in the reason sentence', () => {
    const key = { reasonCode: 'aggregates_key', checkStatus: 'failed' as const, evidence: { checks: { ...ALL_PASSED, not_key: 'failed', dry_run: 'not_run' }, field: 'orders.store_id', basis: 'foreign_key' } };
    expect(metricEvidenceText(key)).toBe('It sums or averages orders.store_id, a key (a foreign key). The result has no meaning.');
    expect(metricEvidenceText({ reasonCode: 'aggregates_code', checkStatus: 'failed', evidence: {} })).toBe('It averages a code. The average has no meaning.');
    expect(
      metricEvidenceText({ reasonCode: 'plain_aggregate', checkStatus: 'failed', evidence: { defaultAggregation: { field: 'orders.tax_amount', aggregation: 'sum' } } }),
    ).toBe('A plain sum of one column. Kept as the default aggregation of orders.tax_amount instead of a metric.');
    expect(metricEvidenceText({ reasonCode: 'column_missing', checkStatus: 'failed', evidence: { missingColumns: ['orders.amt', 'orders.qty'] } })).toBe(
      'Columns it names do not exist: orders.amt and orders.qty.',
    );
    expect(metricEvidenceText({ reasonCode: 'no_join_path', checkStatus: 'failed', evidence: { disconnected: ['stores'] } })).toBe(
      'No relationship of the model joins stores to the other datasets it uses.',
    );
    expect(metricReasonParams({ evidence: { duplicateOf: 'order_count' } }).other).toBe('order_count');
  });

  it('gives the reason of a failed metric from its first failed check when the row has none', () => {
    expect(
      metricEvidenceText({ reasonCode: null, checkStatus: 'failed', evidence: { checks: { parses: 'passed', not_duplicate: 'failed' }, duplicateOf: 'order_count' } }),
    ).toBe('Same expression as order_count.');
  });

  it('never reads an inconclusive or unchecked metric as passed', () => {
    expect(
      metricVerdictSentence({ reasonCode: 'dry_run_disabled', checkStatus: 'inconclusive', evidence: { checks: { ...ALL_PASSED, dry_run: 'inconclusive' }, dryRun: { outcome: 'inconclusive', reason: 'dry_run_disabled' } } }),
    ).toBe('A check could not run. The dry run is switched off, so the result was not checked.');
    expect(metricVerdictSentence({ reasonCode: null, checkStatus: 'inconclusive', evidence: { dryRun: { outcome: 'inconclusive', reason: 'dry_run_error' } } })).toBe(
      'A check could not run. The warehouse did not answer the dry run (a timeout or a permission error), so the result was not checked.',
    );
    expect(metricEvidenceText({ reasonCode: null, checkStatus: 'not_checked', evidence: {} })).toBe('Not checked yet.');
    expect(metricEvidenceText({ reasonCode: null, checkStatus: 'not_checked', evidence: null })).toBe('Not checked yet.');
    expect(metricEvidenceText({ reasonCode: null, checkStatus: 'not_checked', evidence: { checks: { parses: 'not_run' } } })).toBe('Passed 0 of 1 checks.');
  });
});

describe('metrics that do not run on the data source (#563)', () => {
  it('only a failed dry run counts, also when the code is read from the evidence', () => {
    expect(metricDoesNotRun({ reasonCode: 'dry_run_failed', checkStatus: 'failed', evidence: {} })).toBe(true);
    expect(metricDoesNotRun({ reasonCode: null, checkStatus: 'failed', evidence: { dryRun: { outcome: 'failed', reason: 'query_failed' } } })).toBe(true);
    expect(metricDoesNotRun({ reasonCode: 'aggregates_key', checkStatus: 'failed', evidence: {} })).toBe(false);
    expect(metricDoesNotRun({ reasonCode: 'returns_null', checkStatus: 'failed', evidence: {} })).toBe(false);
    expect(metricDoesNotRun({ reasonCode: 'dry_run_error', checkStatus: 'inconclusive', evidence: {} })).toBe(false);
  });

  it('says a passed formula was corrected, only when the evidence says so', () => {
    const e = { checks: { parses: 'passed' } };
    expect(metricEvidenceText({ reasonCode: null, checkStatus: 'passed', evidence: { ...e, repaired: true } })).toBe('Passed 1 of 1 checks. Formula corrected for the data source.');
    expect(metricEvidenceText({ reasonCode: null, checkStatus: 'passed', evidence: e })).toBe('Passed 1 of 1 checks.');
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
