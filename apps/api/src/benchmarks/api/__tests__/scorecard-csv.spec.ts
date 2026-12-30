import { computeScorecard, type ScorecardTrialInput } from '../../scorecard';
import { scorecardCsvRows, scorecardToCsv, SCORECARD_CSV_COLUMNS } from '../scorecard-csv';

const trial = (over: Partial<ScorecardTrialInput>): ScorecardTrialInput => ({
  id: Math.random().toString(36).slice(2),
  questionId: 'q1',
  category: 'simple',
  armRef: 'a1',
  armLabel: 'A',
  armMode: 'ontology',
  trialIndex: 1,
  status: 'completed',
  verdict: 'pass',
  failureReason: null,
  expectedOutcome: 'answer',
  outcome: 'answer',
  durationMs: 1000,
  timeToFirstTextMs: 500,
  llmCalls: 3,
  promptTokens: 100,
  completionTokens: 10,
  costUsd: 0.01,
  costKnown: true,
  retrievalRecall: 1,
  guards: null,
  ...over,
});

describe('scorecardToCsv', () => {
  const scorecard = computeScorecard({
    arms: [
      { ref: 'a1', label: 'GPT, fast', mode: 'ontology' },
      { ref: 'a2', label: '=evil', mode: 'schema_only' },
    ],
    trials: [
      trial({ questionId: 'q1', category: 'simple', armRef: 'a1' }),
      trial({ questionId: 'q2', category: 'join', armRef: 'a1', verdict: 'fail', failureReason: 'wrong_result' }),
      trial({ questionId: 'q1', category: 'simple', armRef: 'a2', armMode: 'schema_only', verdict: 'fail', failureReason: 'wrong_outcome' }),
      trial({ questionId: 'q2', category: 'join', armRef: 'a2', armMode: 'schema_only', verdict: 'error', failureReason: 'timeout', costKnown: false }),
    ],
    healthMaxErrorRate: 0.05,
    now: new Date('2026-12-21T00:00:00Z'),
  });

  it('a header, one row per arm, then one per arm x category, with the scorecard figures', () => {
    const rows = scorecardCsvRows(scorecard);
    expect(rows[0]).toBe(SCORECARD_CSV_COLUMNS.join(','));
    const arms = scorecard.arms.length;
    const cats = scorecard.arms.reduce((n, a) => n + a.categories.length, 0);
    expect(rows).toHaveLength(1 + arms + cats);

    const header = rows[0].split(',');
    const arm = scorecard.arms.find((a) => a.ref === 'a1')!;
    const armLine = rows.find((r) => r.startsWith('arm,a1,'))!;
    // The label has a comma: it is quoted; split the rest after it
    expect(armLine).toContain('"GPT, fast"');
    const cells = armLine.replace('"GPT, fast"', 'LABEL').split(',');
    const col = (name: string) => cells[header.indexOf(name)];
    expect(col('accuracy')).toBe(String(arm.accuracy.rate));
    expect(col('accuracy_low')).toBe(String(arm.accuracy.interval!.low));
    expect(col('accuracy_high')).toBe(String(arm.accuracy.interval!.high));
    expect(col('passes')).toBe('1');
    expect(col('fails')).toBe('1');
    expect(col('rank')).toBe(String(arm.ranking.rank));
    expect(col('top_failure_reason')).toBe('wrong_result');
    expect(col('headline_withheld')).toBe(String(scorecard.health.headlineWithheld));

    const catLines = rows.filter((r) => r.startsWith('category,a1,'));
    expect(catLines).toHaveLength(arm.categories.length);
    expect(catLines.map((r) => r.replace('"GPT, fast"', 'LABEL').split(',')[header.indexOf('category')])).toEqual(
      arm.categories.map((c) => c.category),
    );
  });

  it('leaves an unknown cost empty, never 0 (#1395)', () => {
    const card = computeScorecard({ arms: [{ ref: 'a1', label: 'A', mode: 'ontology' }], trials: [trial({ costUsd: null, costKnown: false })], healthMaxErrorRate: 0.05 });
    const [header, line] = scorecardCsvRows(card).map((row) => row.split(','));
    const costs = Object.fromEntries(header.flatMap((name, i) => (/usd|at_least/.test(name) ? [[name, line[i]]] : [])));
    expect(Object.keys(costs).length).toBeGreaterThan(2);
    expect(new Set(Object.entries(costs).map(([name, value]) => (/usd/.test(name) ? value : '')))).toEqual(new Set(['']));
  });

  it('neutralises a formula in an arm label and ends lines with CRLF', () => {
    const csv = scorecardToCsv(scorecard);
    expect(csv).toContain(",'=evil,");
    expect(csv.endsWith('\r\n')).toBe(true);
    expect(csv.split('\r\n').filter(Boolean)).toEqual(scorecardCsvRows(scorecard));
  });
});
