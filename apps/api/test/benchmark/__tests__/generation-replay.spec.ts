/**
 * SMQ.10 (#318): generation quality as a number that can regress visibly,
 * without a paid model run.
 *
 * Runs the whole semantic model generation graph on the built-in fixture
 * suite (`knecta-fixture`) with recorded model answers checked into the
 * repository (`test/benchmark/generation-replay/answers/knecta-fixture.json`),
 * then scores the generated model against the suite's gold model with the
 * product's scoring functions (`src/benchmarks/generated/semantic-model-score.ts`).
 * Deterministic steps (profiling, relationship proof, metric checks and dry
 * run, validation) run for real on the fixture data: DuckDB in memory by
 * default, or PostgreSQL with GENERATION_REPLAY_PG=1. No model key; no
 * model judges anything.
 *
 * The recorded answers are hand-recorded stub answers (their `source` says
 * so): no LLM key was available when SMQ.10 was built. Re-record them from a
 * real model with `test/benchmark/generation-replay/record.ts`.
 *
 * Thresholds: a missed threshold fails the spec. They are never lowered
 * silently: a change to THRESHOLDS states the new numbers and the reason in
 * its pull request (and in docs/research/semantic-model-quality.md §8).
 */
import * as fs from 'fs';
import { duckEngine, fixtureDiscovery, pgEngine, type Engine, type FixtureDiscovery } from '../generation-replay/fixture-warehouse';
import { ComponentChecksService } from '../../../src/benchmarks/checks/component-checks.service';
import { SuiteRegistry } from '../../../src/benchmarks/suites/suite-registry';
import { loadAnswers, replayModel, type RecordedAnswers } from '../generation-replay/replay-model';
import { runReplay, type ReplayResult } from '../generation-replay/run-replay';
import { FIXTURE_PACK, SCHEMA_SQL_PATH } from '../lib/pack';
import { buildOsiModel } from '../../../src/benchmarks/packs/knecta-fixture/osi-model';
import { validateReadOnly } from '../../../src/connections/drivers/read-only-sql';
import {
  parseSchemaColumnTypes,
  scoreSemanticModel,
  type SemanticModelScore,
} from '../../../src/benchmarks/generated/semantic-model-score';

/** Issue #318 targets: relationships F1 ≥ 0.95, primary keys F1 ≥ 0.95, metric precision ≥ 0.8, no fatal issue. */
const THRESHOLDS = {
  relationshipsF1: 0.95,
  primaryKeysF1: 0.95,
  metricPrecision: 0.8,
};

/**
 * Floors at the first replayed run's figures (SMQ.10) for the figures the
 * issue sets no target for, so that a regression shows. Raise them when
 * generation improves; never lower one without saying why.
 */
const FLOORS = {
  metricsRecall: 1,
  timeDimensionsF1: 1,
  datatypeAccuracy: 1,
  // customers(email) is unique in the data and found from the sample; gold does not list it
  uniqueKeysF1: 0.6667,
};

const usePg = process.env.GENERATION_REPLAY_PG === '1';

describe(`generation replay on the fixture suite (${usePg ? 'PostgreSQL' : 'DuckDB'})`, () => {
  jest.setTimeout(180_000);

  let engine: Engine;
  let answers: RecordedAnswers;
  let llm: ReturnType<typeof replayModel>;
  let result: ReplayResult;
  let score: SemanticModelScore;
  let discovery: FixtureDiscovery;

  beforeAll(async () => {
    engine = usePg ? await pgEngine() : await duckEngine();
    answers = loadAnswers();
    llm = replayModel(answers);
    discovery = fixtureDiscovery(engine);
    result = await runReplay(llm, discovery);
    score = await scoreSemanticModel(
      buildOsiModel(),
      result.model,
      async (sql) => {
        validateReadOnly(sql, { dialect: engine.name });
        return (await engine.query(sql)).rows[0]?.[0] ?? null;
      },
      { schemaTypes: parseSchemaColumnTypes(fs.readFileSync(SCHEMA_SQL_PATH, 'utf8')), elements: result.elements },
    );
    // The figures, for the PR and docs/research/semantic-model-quality.md §8
    const f = (n: number | null | undefined) => (n === null || n === undefined ? 'n/a' : n.toFixed(4));
    // eslint-disable-next-line no-console
    console.log(
      [
        `Generation replay (${engine.name}, answers: ${answers.source})`,
        `relationships  P ${f(score.relationships.precision)} R ${f(score.relationships.recall)} F1 ${f(score.relationships.f1)} (${score.relationships.matched}/${score.relationships.gold} gold, ${score.relationships.generated} generated)`,
        `primary keys   P ${f(score.primaryKeys.precision)} R ${f(score.primaryKeys.recall)} F1 ${f(score.primaryKeys.f1)}`,
        `metrics (${score.metrics.basis}) P ${f(score.metrics.precision)} R ${f(score.metrics.recall)} F1 ${f(score.metrics.f1)} ` +
          `(${score.metrics.pairs.length} by value, ${score.metrics.matchedViaDefaultAggregation?.length ?? 0} via default aggregation, ${score.metrics.generated} kept)`,
        `unique keys    P ${f(score.uniqueKeys?.precision)} R ${f(score.uniqueKeys?.recall)} F1 ${f(score.uniqueKeys?.f1)} (${score.uniqueKeys?.generated} generated)`,
        `time dims      P ${f(score.timeDimensions?.precision)} R ${f(score.timeDimensions?.recall)} F1 ${f(score.timeDimensions?.f1)}`,
        `datatypes      accuracy ${f(score.datatypes?.accuracy)} (${score.datatypes?.correct}/${score.datatypes?.compared}, reference ${score.datatypes?.reference})`,
        `rejected       ${JSON.stringify(score.rejected)}`,
        `fatal issues   ${(result.report?.validation?.fatal ?? []).length}`,
      ].join('\n'),
    );
  });

  afterAll(async () => {
    await engine?.close();
  });

  it('replays answers recorded for this suite version, labelled with their source', () => {
    expect(['hand_recorded_stub', 'model']).toContain(answers.source);
    expect(answers.note.length).toBeGreaterThan(0);
    // A suite change raises the pack version: re-record the answers for it
    expect(answers.suite).toEqual({ key: FIXTURE_PACK.key, version: FIXTURE_PACK.version });
  });

  it('runs the whole graph: one describe call per table, one relationships, one metrics and one verify_model call', () => {
    expect(result.status).toBe('completed');
    expect(llm.calls).toMatchObject({ describe_dataset: 13, propose_metrics: 1, verify_model: 1 });
    // No finding carries a suggested fix, so no repair call
    expect(llm.calls.repair_model).toBeUndefined();
    // A silent reviewer failure must fail the spec
    expect(result.report.review.ran).toBe(true);
    expect(result.report.review.skippedReason).toBeUndefined();
    expect(result.report.review.passes?.length).toBeGreaterThanOrEqual(1);
    for (const pass of result.report.review.passes ?? []) {
      expect(pass.reviewer).toBe('ran');
      expect(pass.failedCalls).toBe(0);
      expect(pass.skippedReason).toBeUndefined();
    }
    expect(llm.calls.generate_relationships).toBeGreaterThanOrEqual(1);
    expect(result.report.datasets).toMatchObject({ selected: 13, generated: 13 });
  });

  it('has no fatal validation issue', () => {
    expect(result.report.validation.fatal).toEqual([]);
  });

  it(`relationships F1 ≥ ${THRESHOLDS.relationshipsF1}`, () => {
    expect(score.relationships.f1).toBeGreaterThanOrEqual(THRESHOLDS.relationshipsF1);
  });

  it(`primary keys F1 ≥ ${THRESHOLDS.primaryKeysF1}`, () => {
    expect(score.primaryKeys.f1).toBeGreaterThanOrEqual(THRESHOLDS.primaryKeysF1);
  });

  it(`metric precision by evaluated value ≥ ${THRESHOLDS.metricPrecision}`, () => {
    expect(score.metrics).toMatchObject({ status: 'scored', basis: 'value' });
    expect(score.metrics.unevaluated).toEqual([]);
    expect(score.metrics.precision).toBeGreaterThanOrEqual(THRESHOLDS.metricPrecision);
  });

  it('counts the gold plain aggregates SMQ.8 records as default aggregations', () => {
    expect(score.metrics.matchedViaDefaultAggregation?.map((m) => m.gold).sort()).toEqual(['gross_revenue', 'units_on_hand', 'units_sold']);
    expect(score.metrics.recall).toBeGreaterThanOrEqual(FLOORS.metricsRecall);
  });

  it('keeps the other figures at or above the recorded floors', () => {
    expect(score.timeDimensions!.f1).toBeGreaterThanOrEqual(FLOORS.timeDimensionsF1);
    expect(score.datatypes).toMatchObject({ status: 'scored', reference: 'schema' });
    expect(score.datatypes!.accuracy).toBeGreaterThanOrEqual(FLOORS.datatypeAccuracy);
    expect(score.uniqueKeys!.f1).toBeGreaterThanOrEqual(FLOORS.uniqueKeysF1);
  });

  it('counts rejected proposals by reason code from the element rows', () => {
    expect(score.rejected!.total).toBe(result.elements.filter((e) => !e.inModel).length);
    expect(score.rejected!.byKind.metric).toEqual(result.report.metrics.rejectedByReason);
  });

  it('the semantic_model_vs_gold component check reports the same figures on the replayed model', async () => {
    const prisma = {
      semanticModel: { findUnique: async () => ({ model: result.model }) },
      semanticModelElement: { findMany: async () => result.elements.map(({ kind, inModel, reasonCode }) => ({ kind, inModel, reasonCode })) },
    };
    const service = new ComponentChecksService(prisma as any, null as any, null as any, null as any, null as any, null as any, discovery as any);
    const check = await service.semanticModelCheck({
      suite: new SuiteRegistry().load(FIXTURE_PACK.key),
      install: { generatedSemanticModelId: 'replay-model', generatedStatus: 'ready', connectionId: 'replay-connection', databaseName: null } as any,
    });
    expect(check.perQuestion.map((q) => [q.questionId, q.outcome])).toEqual([
      ['relationships', 'passed'],
      ['metrics', 'failed'],
      ['primary_keys', 'passed'],
      ['unique_keys', 'failed'],
      ['time_dimensions', 'passed'],
      ['datatypes', 'passed'],
      ['rejected_proposals', 'skipped'],
    ]);
    expect(check).toMatchObject({ name: 'semantic_model_vs_gold', outcome: 'failed', total: 6, passed: 4 });
    expect(check.metrics).toEqual({
      relationshipsPrecision: score.relationships.precision,
      relationshipsRecall: score.relationships.recall,
      relationshipsF1: score.relationships.f1,
      metricsPrecision: score.metrics.precision,
      metricsRecall: score.metrics.recall,
      metricsF1: score.metrics.f1,
      primaryKeysPrecision: score.primaryKeys.precision,
      primaryKeysRecall: score.primaryKeys.recall,
      primaryKeysF1: score.primaryKeys.f1,
      metricsMatchedViaDefaultAggregation: 3,
      uniqueKeysPrecision: score.uniqueKeys!.precision,
      uniqueKeysRecall: score.uniqueKeys!.recall,
      uniqueKeysF1: score.uniqueKeys!.f1,
      timeDimensionsPrecision: 1,
      timeDimensionsRecall: 1,
      timeDimensionsF1: 1,
      datatypeAccuracy: score.datatypes!.accuracy,
      rejectedProposals: 6,
      rejectedRelationships: 0,
      rejectedMetrics: 6,
    });
    const metrics = check.perQuestion.find((q) => q.questionId === 'metrics')!;
    expect(metrics.data).toMatchObject({ basis: 'value', matchedViaDefaultAggregation: expect.arrayContaining([expect.objectContaining({ gold: 'gross_revenue' })]) });
    // Names, counts and reason codes only: no SQL in the stored result
    expect(JSON.stringify(check)).not.toMatch(/SELECT|SUM\(/i);
  });
});
