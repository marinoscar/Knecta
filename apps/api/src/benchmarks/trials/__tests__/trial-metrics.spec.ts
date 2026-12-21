import { buildArmProviderConfig, providerConfigFromSettings, snapshotHasAgentConfigs } from '../arm-config';
import { caveatCount, guardOutcomes, joinViolationsOf, modelsOf } from '../trial-metrics';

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
  it('records each guard that ran, with fired', () => {
    const guards = guardOutcomes({
      routing: {
        conceptCoverage: { checked: true, missing: ['churn'] },
        ambiguousDate: { checked: true, clarified: false, timeIntent: true, candidates: [], joinAlternatives: [], resolvedBy: null, resolvedTo: [] },
      },
      requirements: { extracted: 2, dropped: 0, checked: [{ outcome: 'met' }, { outcome: 'unmet' }], sentBack: true },
      answerCheck: { outcome: 'ok', cited: 1, supported: 1 },
      stepResults: [{ stepId: 1, emptyResultProbe: { outcome: 'repaired', repaired: true } }],
    });
    expect(guards).toEqual({
      conceptCoverage: { fired: true, checked: true, missing: 1 },
      ambiguousDate: { fired: false, checked: true, clarified: false, roundLimitReached: false },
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
