import { buildArmProviderConfig, providerConfigFromSettings, snapshotHasAgentConfigs } from '../arm-config';
import {
  caveatCount,
  eventsOfSubQuestion,
  guardOutcomes,
  joinViolationsOf,
  modelsOf,
  primaryFinding,
  primaryFindingSql,
  researchMetricsOf,
  researchReportOf,
} from '../trial-metrics';

describe('arm configuration (per-phase agentConfigs honoured)', () => {
  const settings = {
    agentConfigs: {
      dataAgent: {
        openai: { model: 'gpt-5', temperature: 0, phases: { planner: { model: 'gpt-5.1', reasoningLevel: 'high' }, sql: { reasoningLevel: 'low' } } },
      },
    },
  };

  it('reads the provider block of a snapshot', () => {
    expect(snapshotHasAgentConfigs(settings)).toBe(true);
    expect(snapshotHasAgentConfigs({ dataAgent: {} })).toBe(false);
    expect(providerConfigFromSettings(settings, 'anthropic')).toBeNull();
  });

  it('keeps the settings phases when the arm sets nothing', () => {
    expect(buildArmProviderConfig(providerConfigFromSettings(settings, 'openai'), {})).toEqual(settings.agentConfigs.dataAgent.openai);
  });

  it('applies the arm model everywhere and the arm phases on top', () => {
    const config = buildArmProviderConfig(providerConfigFromSettings(settings, 'openai'), {
      model: 'gpt-5-mini',
      phases: { sql: { model: 'gpt-5-nano' }, explainer: { temperature: 0.2 } },
    });
    expect(config).toEqual({
      model: 'gpt-5-mini',
      temperature: 0,
      phases: {
        planner: { reasoningLevel: 'high' },
        sql: { reasoningLevel: 'low', model: 'gpt-5-nano' },
        explainer: { temperature: 0.2 },
      },
    });
    // The snapshot is not mutated
    expect(settings.agentConfigs.dataAgent.openai.phases.planner.model).toBe('gpt-5.1');
  });
});

describe('trial metrics from message metadata and traces', () => {
  it.each([['none', true], ['partial', true], ['inconclusive', false], ['full', false]])('period coverage %s: fired %s, no date kept (#855)', (overlap, fired) => {
    const metadata = { periodCoverage: { overlap, filters: [{ covered: { min: '2023-01-02', max: null } }] } };
    expect(guardOutcomes(metadata)).toEqual({ periodCoverage: { fired, outcome: overlap } });
  });

  it('records each guard that ran, with fired', () => {
    const guards = guardOutcomes({
      routing: {
        conceptCoverage: { checked: true, missing: ['churn'] },
        ambiguousDate: { checked: true, clarified: false, timeIntent: true, candidates: [], joinAlternatives: [], resolvedBy: null, resolvedTo: [] },
        competingMeasures: { checked: true, phrases: 1, candidates: [{ dataset: 'churn', field: 'x' }], resolvedBy: null, resolvedTo: [], clarified: true },
      },
      requirements: { extracted: 2, dropped: 0, checked: [{ outcome: 'met' }, { outcome: 'unmet' }], sentBack: true },
      answerCheck: { outcome: 'ok', cited: 1, supported: 1 },
      stepResults: [{ stepId: 1, emptyResultProbe: { outcome: 'repaired', repaired: true } }],
    });
    expect(guards).toEqual({
      conceptCoverage: { fired: true, checked: true, missing: 1 },
      ambiguousDate: { fired: false, checked: true, clarified: false, roundLimitReached: false },
      competingMeasures: { fired: true, checked: true, clarified: true, roundLimitReached: false },
      requirements: { fired: true, extracted: 2, checked: 2, unmet: 1, sentBack: true },
      answerCheck: { fired: false, outcome: 'ok' },
      emptyResultProbe: { fired: true, probes: 1, outcome: 'repaired', repaired: true },
    });
    expect(JSON.stringify(guards)).not.toContain('churn');
  });

  it('records nothing for guards that are off', () => {
    expect(guardOutcomes({ caveats: [] })).toEqual({});
    expect(guardOutcomes(null)).toEqual({});
  });

  it('counts caveats and models', () => {
    expect(caveatCount({ caveats: ['a', 'b'] })).toBe(2);
    expect(caveatCount({})).toBe(0);
    expect(
      modelsOf([
        { provider: 'openai', model: 'a' },
        { provider: 'openai', model: 'b' },
        { provider: 'openai', model: 'b' },
      ]),
    ).toEqual([
      { provider: 'openai', model: 'b', calls: 2 },
      { provider: 'openai', model: 'a', calls: 1 },
    ]);
  });

  it('checks the joins of the simple tier (validate artifact)', () => {
    const step = {
      stepId: 1,
      strategy: 'sql',
      datasets: ['orders', 'customers'],
      bridgeDatasets: [],
      status: 'connected',
      tree: {
        datasets: ['orders', 'customers'],
        edges: [{ fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['id'], relationshipName: 'orders_customer' }],
      },
      alternatives: [],
      droppedDatasets: [],
      warnings: [],
    };
    const spec = (rels: string[]) => ({
      stepId: 1,
      fullSql: 'SELECT 1',
      relationshipsUsed: rels,
      datasetsUsed: ['orders', 'customers'],
      measureDatasets: [],
      groupByColumns: [],
    });
    const events = (rels: string[]) => [
      { at: 0, event: { type: 'phase_artifact', phase: 'validate', artifact: { version: 2, steps: [step], querySpecs: [spec(rels)] } } },
    ];
    expect(joinViolationsOf(events(['orders_customer']), {})).toEqual([]);
    expect(joinViolationsOf(events(['made_up'])!, {})!.length).toBeGreaterThan(0);
    expect(joinViolationsOf([], {})).toBeNull();
  });
});

describe('research report (DA4.17)', () => {
  const metadata = {
    research: {
      report: {
        findings: [
          { id: 'f1', subQuestionId: 'sq1', status: 'confirmed', primary: false, evidence: { queries: [{ sql: 'SELECT 1', engine: 'warehouse', rowCount: 1 }] } },
          {
            id: 'f2',
            subQuestionId: 'sq2',
            status: 'confirmed',
            primary: true,
            evidence: { queries: [{ sql: 'SELECT a', engine: 'warehouse', rowCount: 4 }, { sql: 'SELECT b', engine: 'warehouse', rowCount: 4 }] },
          },
          { id: 'f3', subQuestionId: 'sq3', status: 'not_answerable', primary: false, evidence: { queries: [] } },
        ],
        unanswered: [{ what: 'Customer satisfaction', reason: 'no_data_yet' }],
        stoppedBy: 'done',
        totals: { subQuestions: 3, queries: 3, llmCalls: 9 },
      },
    },
  };

  it('is null for a Standard answer', () => {
    expect(researchReportOf({ routing: {} })).toBeNull();
    expect(researchReportOf(null)).toBeNull();
    expect(researchReportOf({ research: { report: { findings: 'x' } } })).toBeNull();
  });

  it('reads findings, the primary finding and its last statement', () => {
    const report = researchReportOf(metadata)!;
    expect(report.findings).toHaveLength(3);
    expect(primaryFinding(report)?.id).toBe('f2');
    expect(primaryFindingSql(report)).toEqual({ sql: 'SELECT b', rerunnable: true });
    expect(researchMetricsOf(report)).toEqual({ subQuestions: 3, queries: 3, stoppedBy: 'done', findings: 3, answeredFindings: 2, unanswered: 1 });
  });

  it('marks a primary finding computed in DuckDB as not re-runnable, and no primary as no SQL', () => {
    const duck = JSON.parse(JSON.stringify(metadata));
    duck.research.report.findings[1].evidence.queries.push({ sql: 'SELECT c FROM f1', engine: 'duckdb', rowCount: 4 });
    expect(primaryFindingSql(researchReportOf(duck)!)).toEqual({ sql: 'SELECT c FROM f1', rerunnable: false });
    const none = JSON.parse(JSON.stringify(metadata));
    none.research.report.findings.forEach((f: { primary: boolean }) => (f.primary = false));
    expect(primaryFindingSql(researchReportOf(none)!)).toEqual({ sql: null, rerunnable: true });
  });

  it('selects the events of one sub-question', () => {
    const events = [
      { at: 1, event: { type: 'phase_artifact', subQuestionId: 'sq1' } },
      { at: 2, event: { type: 'phase_artifact', subQuestionId: 'sq2' } },
      { at: 3, event: { type: 'message_complete' } },
    ] as any;
    expect(eventsOfSubQuestion(events, 'sq2')).toEqual([events[1]]);
    expect(eventsOfSubQuestion(events, null)).toEqual([]);
  });
});
