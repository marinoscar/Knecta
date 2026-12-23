import { buildRunContext, snapshotSettings } from './build-run-context';
import { DIAGNOSTICS_SCHEMA_VERSION } from './types';
import { resolveDataAgentSettings } from '../../common/schemas/settings.schema';

describe('snapshotSettings', () => {
  it('keeps booleans, finite numbers, null and short strings, nested', () => {
    expect(snapshotSettings({ a: true, b: 3, c: null, d: 'x', e: { f: false } })).toEqual({
      a: true,
      b: 3,
      c: null,
      d: 'x',
      e: { f: false },
    });
  });

  it('drops long strings, non-finite numbers, functions and dates', () => {
    const out = snapshotSettings({
      long: 'z'.repeat(101),
      max: 'z'.repeat(100),
      nan: NaN,
      inf: Infinity,
      fn: () => 1,
      when: new Date(),
      missing: undefined,
    });
    expect(out).toEqual({ max: 'z'.repeat(100) });
  });

  it('replaces a list by its count', () => {
    expect(snapshotSettings({ denyPatterns: ['ssn', 'card'] })).toEqual({ denyPatternsCount: 2 });
  });

  it.each([
    'apiKey',
    'api_key',
    'api-key',
    'clientSecret',
    'password',
    'passwd',
    'credentials',
    'accessKey',
    'privateKey',
    'authorization',
    'bearerToken',
    'cookie',
    'uptraceDsn',
  ])('never copies a %s key, at any depth and whatever its value', (key) => {
    const planted = 'SENTINEL-VALUE';
    const out = snapshotSettings({ [key]: planted, nested: { [key]: { deeper: planted }, ok: 1 } });
    expect(out).toEqual({ nested: { ok: 1 } });
    expect(JSON.stringify(out)).not.toContain(planted);
  });

  it('keeps token budget settings, which are numbers and not secrets', () => {
    expect(snapshotSettings({ schemaTokenBudget: 30000, contextBudgetTokens: 6000 })).toEqual({
      contextBudgetTokens: 6000,
      schemaTokenBudget: 30000,
    });
  });

  it('returns an empty object for anything that is not a plain object', () => {
    for (const value of [null, undefined, 3, 'text', ['a'], new Date()]) {
      expect(snapshotSettings(value)).toEqual({});
    }
  });
});

describe('buildRunContext', () => {
  const PATTERN = 'PLANTED_DENY_PATTERN_[0-9]{9}';

  it('holds schemaVersion 1 and a null commit and provider when not recorded', () => {
    const context = buildRunContext({});
    expect(DIAGNOSTICS_SCHEMA_VERSION).toBe(1);
    expect(context).toEqual({
      schemaVersion: 1,
      commit: null,
      mode: 'standard',
      provider: null,
      modelsByPhase: {},
      versions: {
        semanticModelId: null,
        semanticModelVersion: null,
        ontologySourceModelHash: null,
        ontologyOutOfDate: null,
        businessLayerVersion: null,
        graphVersion: null,
      },
      settings: { dataAgent: {}, agentConfig: null },
    });
    expect(buildRunContext({ commit: '' }).commit).toBeNull();
  });

  it('records the commit, mode, provider and the model of each phase', () => {
    const context = buildRunContext({
      commit: 'abc1234',
      mode: 'deep_research',
      provider: 'openai',
      phaseInfo: {
        sql: { model: 'm-sql', reasoningEffort: 'medium', temperature: 0.2, apiKey: 'SENTINEL' },
        default: { model: 'm', reasoningEffort: undefined },
        broken: { reasoningEffort: 'low' },
      },
    });
    expect(context.commit).toBe('abc1234');
    expect(context.mode).toBe('deep_research');
    expect(context.provider).toBe('openai');
    expect(context.modelsByPhase).toEqual({
      default: { model: 'm', reasoningEffort: null },
      sql: { model: 'm-sql', reasoningEffort: 'medium', temperature: 0.2 },
    });
    expect(JSON.stringify(context)).not.toContain('SENTINEL');
  });

  it('keeps only the count of valueIndex.denyPatterns, never a pattern', () => {
    const defaults = resolveDataAgentSettings(undefined);
    const dataAgent = { ...defaults, valueIndex: { ...defaults.valueIndex, denyPatterns: [PATTERN, 'SECOND_PATTERN'] } };
    const context = buildRunContext({ dataAgentSettings: dataAgent });
    const valueIndex = context.settings.dataAgent.valueIndex as Record<string, unknown>;
    expect(valueIndex.denyPatternsCount).toBe(2);
    expect(valueIndex).not.toHaveProperty('denyPatterns');
    const text = JSON.stringify(context);
    expect(text).not.toContain('PLANTED_DENY_PATTERN');
    expect(text).not.toContain('SECOND_PATTERN');
    for (const pattern of defaults.valueIndex.denyPatterns) {
      expect(text).not.toContain(JSON.stringify(pattern));
    }
    // the rest of the effective block is there
    expect(context.settings.dataAgent).toHaveProperty('guards.conceptCoverage.enabled', true);
  });

  it('snapshots the agent config without secrets or long text', () => {
    const context = buildRunContext({
      agentConfig: {
        model: 'm',
        temperature: 0,
        apiKey: 'sk-SENTINEL',
        credentials: { key: 'SENTINEL' },
        note: 'n'.repeat(500),
        phases: { sql: { model: 'x', password: 'SENTINEL' } },
      },
    });
    expect(context.settings.agentConfig).toEqual({ model: 'm', temperature: 0, phases: { sql: { model: 'x' } } });
    expect(JSON.stringify(context)).not.toContain('SENTINEL');
  });
});
