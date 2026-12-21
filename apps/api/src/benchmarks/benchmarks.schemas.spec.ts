import {
  benchmarkConfigSchema,
  benchmarkChecksSchema,
  benchmarkSummarySchema,
  benchmarkResultSummarySchema,
  benchmarkCheckRunResultsSchema,
} from './benchmarks.schemas';

const validConfig = {
  questionIds: ['q1', 'q2'],
  arms: [
    { ref: 'a', label: 'A', provider: 'openai', model: 'gpt-x' },
    { ref: 'b', label: 'B', provider: 'openai', mode: 'schema_only' },
  ],
  trialsPerQuestion: 3,
  budgetUsd: 20,
  trialTimeoutSeconds: 180,
  orderSeed: 42,
};

describe('benchmark JSON schemas (BM.4)', () => {
  it('accepts a config and defaults the arm mode to ontology', () => {
    const cfg = benchmarkConfigSchema.parse(validConfig);
    expect(cfg.arms[0].mode).toBe('ontology');
    expect(cfg.arms[1].mode).toBe('schema_only');
  });

  it('rejects duplicate arm refs, no questions, bad trials and unknown modes', () => {
    expect(
      benchmarkConfigSchema.safeParse({ ...validConfig, arms: [validConfig.arms[0], validConfig.arms[0]] }).success,
    ).toBe(false);
    expect(benchmarkConfigSchema.safeParse({ ...validConfig, questionIds: [] }).success).toBe(false);
    expect(benchmarkConfigSchema.safeParse({ ...validConfig, trialsPerQuestion: 11 }).success).toBe(false);
    expect(
      benchmarkConfigSchema.safeParse({
        ...validConfig,
        arms: [{ ref: 'a', label: 'A', provider: 'openai', mode: 'other' }],
      }).success,
    ).toBe(false);
  });

  it('accepts agentMode on an ontology arm and refuses deep_research on a schema_only arm (DA4.15)', () => {
    const research = benchmarkConfigSchema.parse({
      ...validConfig,
      arms: [{ ref: 'a', label: 'A', provider: 'openai', agentMode: 'deep_research' }],
    });
    expect(research.arms[0].agentMode).toBe('deep_research');
    expect(benchmarkConfigSchema.parse(validConfig).arms[0]).not.toHaveProperty('agentMode');
    expect(
      benchmarkConfigSchema.safeParse({
        ...validConfig,
        arms: [{ ref: 'b', label: 'B', provider: 'openai', mode: 'schema_only', agentMode: 'deep_research' }],
      }).success,
    ).toBe(false);
    expect(
      benchmarkConfigSchema.safeParse({ ...validConfig, arms: [{ ref: 'a', label: 'A', provider: 'openai', agentMode: 'fast' }] }).success,
    ).toBe(false);
  });

  it('accepts phase overrides and rejects unknown phases', () => {
    const arm = { ref: 'a', label: 'A', provider: 'openai' };
    expect(
      benchmarkConfigSchema.safeParse({
        ...validConfig,
        arms: [{ ...arm, phases: { sql: { model: 'm', reasoningLevel: 'high' } } }],
      }).success,
    ).toBe(true);
    expect(
      benchmarkConfigSchema.safeParse({ ...validConfig, arms: [{ ...arm, phases: { nope: {} } }] }).success,
    ).toBe(false);
  });

  it('validates checks, result summary and check-run results', () => {
    expect(benchmarkChecksSchema.safeParse([{ name: 'rows', pass: true, detail: null }]).success).toBe(true);
    expect(benchmarkChecksSchema.safeParse([{ name: 'x', pass: 'maybe' }]).success).toBe(false);
    expect(benchmarkResultSummarySchema.safeParse({ expectedRowCount: 3, actualRowCount: 2, mismatchKind: 'rows' }).success).toBe(true);
    expect(
      benchmarkCheckRunResultsSchema.parse({ checks: [{ name: 'c', outcome: 'passed', total: 1, passed: 1 }] }).checks[0].perQuestion,
    ).toEqual([]);
  });

  it('requires the summary format version', () => {
    const summary = {
      formatVersion: 1,
      generatedAt: '2026-12-21T00:00:00Z',
      totalTrials: 0,
      completedTrials: 0,
      erroredTrials: 0,
      healthy: true,
      spentUsd: 0,
      costKnown: true,
      arms: [],
    };
    expect(benchmarkSummarySchema.safeParse(summary).success).toBe(true);
    expect(benchmarkSummarySchema.safeParse({ ...summary, formatVersion: 2 }).success).toBe(false);
  });
});
