import {
  DEFAULT_GUARD_SETTINGS,
  DEFAULT_RESEARCH_SETTINGS,
  researchSettingsSchema,
  DEFAULT_VALUE_INDEX_DENY_PATTERNS,
  guardsSettingsSchema,
  mergeGuardSettings,
  dataAgentSettingsSchema,
  DIAGNOSTICS_RETENTION_DAYS_DEFAULT,
  dataAgentSettingsPatchSchema,
  mcpSettingsSchema,
  benchmarksSettingsSchema,
  benchmarksSettingsPatchSchema,
  resolveBenchmarksSettings,
  passwordSettingsSchema,
  authSettingsSchema,
  authSettingsPatchSchema,
  authSettingsInputSchema,
  resolveAuthSettings,
  resolvePasswordSettings,
  resolveDataAgentSettings,
  resolveMcpSettings,
  systemSettingsSchema,
} from './settings.schema';
import {
  updateSystemSettingsSchema,
  patchSystemSettingsSchema,
} from '../../settings/dto/update-system-settings.dto';

describe('mcp settings schema', () => {
  const defaults = {
    enabled: true,
    allowDynamicRegistration: true,
    acceptClientMetadataDocuments: true,
    redirectHostAllowlist: [],
    sessionIdleMinutes: 30,
    askQuestionTimeoutSeconds: 120,
  };

  it('fills defaults, and old settings rows without mcp still parse', () => {
    expect(resolveMcpSettings(undefined)).toEqual(defaults);
    expect(resolveMcpSettings({ enabled: false })).toEqual({ ...defaults, enabled: false });
    expect(systemSettingsSchema.parse({ ui: { allowUserThemeOverride: true }, features: {} }).mcp).toBeUndefined();
  });

  it('an invalid stored block falls back to defaults', () => {
    expect(resolveMcpSettings({ sessionIdleMinutes: 'x' })).toEqual(defaults);
  });

  it('normalizes and validates hostnames', () => {
    expect(mcpSettingsSchema.parse({ redirectHostAllowlist: [' Claude.AI '] }).redirectHostAllowlist).toEqual([
      'claude.ai',
    ]);
    for (const bad of ['https://claude.ai', 'claude.ai/x', 'a b', '-x.com', '']) {
      expect(mcpSettingsSchema.safeParse({ redirectHostAllowlist: [bad] }).success).toBe(false);
    }
  });

  it.each([
    ['sessionIdleMinutes', 4, false],
    ['sessionIdleMinutes', 5, true],
    ['sessionIdleMinutes', 1440, true],
    ['sessionIdleMinutes', 1441, false],
    ['askQuestionTimeoutSeconds', 9, false],
    ['askQuestionTimeoutSeconds', 10, true],
    ['askQuestionTimeoutSeconds', 220, true],
    ['askQuestionTimeoutSeconds', 221, false],
  ])('%s = %i valid: %s', (key, value, ok) => {
    expect(mcpSettingsSchema.safeParse({ [key]: value }).success).toBe(ok);
  });
});

const guards = {
  conceptCoverage: { enabled: true, lookAgain: { enabled: true } },
  ambiguousDate: { enabled: true },
  competingMeasures: { enabled: false },
  emptyResultProbe: { enabled: true, maxFilters: 4 },
  requirementsCheck: { enabled: false },
  answerNumbers: { enabled: false },
  information: { enabled: true },
  metricConformance: { enabled: true, repair: false },
  sourceChanges: { enabled: false, maxAgeHours: 48 },
  datasetsOnly: { enabled: true },
  periodCoverage: { enabled: true },
  partialAnswer: { mode: 'observe' as const },
};

const research = {
  maxSubQuestions: 8,
  maxQueries: 20,
  maxLlmCalls: 40,
  maxConceptToolCalls: 15,
  maxDurationSeconds: 300,
  maxParallel: 3,
  budgetUsd: 2,
  intermediateRowCap: 10000,
  investigation: { mode: 'tools', maxToolCallsPerSubQuestion: 24, maxProbesPerSubQuestion: 10, probeRowCap: 100 },
};

describe('dataAgent research settings (epic #333, DA4.8)', () => {
  it('defaults every key; there is no on/off switch (#540)', () => {
    expect(researchSettingsSchema.parse({})).toEqual(research);
    expect(DEFAULT_RESEARCH_SETTINGS).toEqual(research);
    expect(resolveDataAgentSettings(undefined).research).toEqual(research);
    expect(resolveDataAgentSettings({ research: { maxConceptToolCalls: 0 } }).research).toEqual({
      ...research,
      maxConceptToolCalls: 0,
    });
  });

  it.each([
    ['maxSubQuestions', 0, 21],
    ['maxQueries', 0, 101],
    ['maxLlmCalls', 4, 201],
    ['maxConceptToolCalls', -1, 51],
    ['maxDurationSeconds', 29, 1801],
    ['maxParallel', 0, 9],
    ['budgetUsd', 0.04, 100.01],
    ['intermediateRowCap', 99, 50001],
  ])('refuses %s outside its range', (key, below, above) => {
    expect(researchSettingsSchema.safeParse({ [key]: below }).success).toBe(false);
    expect(researchSettingsSchema.safeParse({ [key]: above }).success).toBe(false);
    expect(dataAgentSettingsPatchSchema.safeParse({ research: { [key]: above } }).success).toBe(false);
  });

  it('accepts the range ends; integers stay integers', () => {
    expect(researchSettingsSchema.safeParse({ maxSubQuestions: 1, maxLlmCalls: 200, budgetUsd: 0.05, intermediateRowCap: 50000 }).success).toBe(true);
    expect(researchSettingsSchema.safeParse({ maxQueries: 2.5 }).success).toBe(false);
  });

  it('the patch schema accepts one key without filling defaults', () => {
    expect(dataAgentSettingsPatchSchema.parse({ research: { maxQueries: 5 } }).research).toEqual({ maxQueries: 5 });
  });

  it.each([
    ['maxToolCallsPerSubQuestion', 3, 4, 60, 61],
    ['maxProbesPerSubQuestion', -1, 0, 30, 31],
    ['probeRowCap', 9, 10, 500, 501],
  ])('checks the range of investigation.%s (#858)', (key, below, min, max, above) => {
    const ok = (value: number) => researchSettingsSchema.safeParse({ investigation: { [key]: value } }).success;
    expect([below, min, max, above].map(ok)).toEqual([false, true, true, false]);
    expect(dataAgentSettingsPatchSchema.safeParse({ research: { investigation: { [key]: above } } }).success).toBe(false);
  });

  it('investigation: two modes only, and a patch of one key fills no default (#858)', () => {
    expect(researchSettingsSchema.safeParse({ investigation: { mode: 'tools' } }).success).toBe(true);
    expect(researchSettingsSchema.safeParse({ investigation: { mode: 'auto' } }).success).toBe(false);
    expect(dataAgentSettingsPatchSchema.parse({ research: { investigation: { mode: 'tools' } } }).research).toEqual({ investigation: { mode: 'tools' } });
  });

  it('the investigation mode is tools unless one is stored; a stored pipeline is kept (#970)', () => {
    const mode = (stored: unknown) => resolveDataAgentSettings(stored).research.investigation.mode;

    expect(researchSettingsSchema.parse({}).investigation.mode).toBe('tools');
    expect(researchSettingsSchema.parse({ investigation: {} }).investigation.mode).toBe('tools');
    // A stored block without the path, at every level
    for (const stored of [{}, { research: {} }, { research: { investigation: { probeRowCap: 50 } } }]) {
      expect(mode(stored)).toBe('tools');
    }
    expect(mode({ research: { investigation: { mode: 'pipeline' } } })).toBe('pipeline');
    expect(mode({ research: { investigation: { mode: 'tools' } } })).toBe('tools');
    // A block that does not validate falls back to the defaults
    expect(resolveDataAgentSettings({ research: { investigation: { mode: 'auto' } } }).research).toEqual(research);
    expect(mode({ research: { maxQueries: 0, investigation: { mode: 'pipeline' } } })).toBe('tools');
  });

  it('accepts and strips a leftover enabled key, in the full and patch schemas (#540)', () => {
    for (const leftover of [false, true, 'yes', null]) {
      const stored = { research: { enabled: leftover, maxQueries: 5 }, fastPath: { enabled: false } };

      expect(researchSettingsSchema.parse({ enabled: leftover })).toEqual(research);
      const resolved = resolveDataAgentSettings(stored);
      expect(resolved.research).toEqual({ ...research, maxQueries: 5 });
      // The rest of the block is read, not replaced by the defaults
      expect(resolved.fastPath.enabled).toBe(false);
      expect(dataAgentSettingsPatchSchema.parse(stored).research).toEqual({ maxQueries: 5 });
    }
  });
});

describe('dataAgent settings schema (DA2.6)', () => {
  const activity = { enabled: true, slowCallSeconds: 30, reasoningSummary: { enabled: false } };
  const valueIndex = {
    enabled: true,
    maxValuesPerField: 1000,
    maxFieldsPerOntology: 200,
    denyPatterns: [...DEFAULT_VALUE_INDEX_DENY_PATTERNS],
  };
  const defaults = {
    grounding: { maxDatasets: 12, schemaTokenBudget: 30000 },
    conversation: { contextBudgetTokens: 6000, historyMessages: 10 },
    valueIndex,
    verifiedQueries: { threshold: 0.75, maxExamples: 3 },
    evidence: { inPrompt: false },
    suggestions: { enabled: true },
    fastPath: { enabled: true },
    guards,
    research,
    // DA5.1 (#471)
    activity,
    llm: { callTimeoutSeconds: 120, callMaxSeconds: 300, degenerateOutputChars: 4000, maxOutputTokens: 16000 },
    // DIAG.3 (#517), DIAG.5 (#519)
    diagnostics: { enabled: true, retentionDays: 90 },
    // ANS.4 (#975)
    feedback: { enabled: true },
    usage: { enabled: true, retentionDays: 0 },
  };

  it('fills defaults, and old settings rows without dataAgent still parse', () => {
    expect(resolveDataAgentSettings(undefined)).toEqual(defaults);
    expect(resolveDataAgentSettings({ grounding: { maxDatasets: 5 } })).toEqual({
      grounding: { maxDatasets: 5, schemaTokenBudget: 30000 },
      conversation: { contextBudgetTokens: 6000, historyMessages: 10 },
      valueIndex,
      verifiedQueries: defaults.verifiedQueries,
      evidence: { inPrompt: false },
      suggestions: { enabled: true },
      fastPath: { enabled: true },
      guards,
      research,
      activity,
      llm: { callTimeoutSeconds: 120, callMaxSeconds: 300, degenerateOutputChars: 4000, maxOutputTokens: 16000 },
      diagnostics: { enabled: true, retentionDays: 90 },
      feedback: { enabled: true },
      usage: { enabled: true, retentionDays: 0 },
    });
    expect(systemSettingsSchema.parse({ ui: { allowUserThemeOverride: true }, features: {} }).dataAgent).toBeUndefined();
  });

  it('feedback can be switched off, in the full and patch schemas (ANS.4, #975)', () => {
    expect(resolveDataAgentSettings({ feedback: { enabled: false } })).toEqual({ ...defaults, feedback: { enabled: false } });
    expect(dataAgentSettingsPatchSchema.parse({ feedback: { enabled: false } })).toEqual({ feedback: { enabled: false } });
    expect(dataAgentSettingsPatchSchema.parse({ feedback: {} })).toEqual({ feedback: {} });
    expect(dataAgentSettingsPatchSchema.safeParse({ feedback: { enabled: 'no' } }).success).toBe(false);
  });

  it('usage takes a switch and 0 or 30-3650 days, in the full and patch schemas (QU.3, #1054)', () => {
    expect(resolveDataAgentSettings({ usage: { enabled: false } })).toEqual({ ...defaults, usage: { enabled: false, retentionDays: 0 } });
    expect(dataAgentSettingsPatchSchema.parse({ usage: { retentionDays: 365 } })).toEqual({ usage: { retentionDays: 365 } });
    expect(dataAgentSettingsPatchSchema.parse({ usage: {} })).toEqual({ usage: {} });
    for (const days of [0, 30, 3650]) expect(dataAgentSettingsPatchSchema.safeParse({ usage: { retentionDays: days } }).success).toBe(true);
    for (const days of [-1, 1, 29, 3651, 30.5]) {
      expect(dataAgentSettingsPatchSchema.safeParse({ usage: { retentionDays: days } }).success).toBe(false);
      expect(dataAgentSettingsSchema.safeParse({ usage: { retentionDays: days } }).success).toBe(false);
    }
  });

  it('an invalid stored block falls back to defaults', () => {
    expect(resolveDataAgentSettings({ grounding: { maxDatasets: 0 } })).toEqual(defaults);
    expect(resolveDataAgentSettings({ grounding: { schemaTokenBudget: 'big' } })).toEqual(defaults);
  });

  it('is kept by the system settings schema', () => {
    const parsed = systemSettingsSchema.parse({
      ui: { allowUserThemeOverride: true },
      features: {},
      dataAgent: { grounding: { maxDatasets: 20 } },
    });
    expect(parsed.dataAgent).toEqual({
      grounding: { maxDatasets: 20, schemaTokenBudget: 30000 },
      conversation: { contextBudgetTokens: 6000, historyMessages: 10 },
      valueIndex,
      verifiedQueries: defaults.verifiedQueries,
      evidence: { inPrompt: false },
      suggestions: { enabled: true },
      fastPath: { enabled: true },
      guards,
      research,
      activity,
      llm: { callTimeoutSeconds: 120, callMaxSeconds: 300, degenerateOutputChars: 4000, maxOutputTokens: 16000 },
      diagnostics: { enabled: true, retentionDays: 90 },
      feedback: { enabled: true },
      usage: { enabled: true, retentionDays: 0 },
    });
    expect(() => dataAgentSettingsSchema.parse({ grounding: { maxDatasets: 51 } })).toThrow();
    expect(() => dataAgentSettingsSchema.parse({ verifiedQueries: { threshold: 1.5 } })).toThrow();
  });

  it('accepts and strips a leftover businessOntology key, in the full and patch schemas (#538)', () => {
    for (const leftover of [{ enabled: false }, { enabled: true }, { enabled: 'yes' }]) {
      const dataAgent = { fastPath: { enabled: false }, businessOntology: leftover };

      const full = dataAgentSettingsSchema.parse(dataAgent);
      const patch = dataAgentSettingsPatchSchema.parse(dataAgent);
      const system = systemSettingsSchema.parse({ ui: { allowUserThemeOverride: true }, features: {}, dataAgent });

      expect(full).not.toHaveProperty('businessOntology');
      expect(patch).toEqual({ fastPath: { enabled: false } });
      expect(system.dataAgent).not.toHaveProperty('businessOntology');
      // The rest of a stored row is kept, not replaced by the defaults
      expect(resolveDataAgentSettings(dataAgent)).toEqual({ ...defaults, fastPath: { enabled: false } });
    }
  });

  it('holds the fast path switch, on by default (DA2.13)', () => {
    expect(resolveDataAgentSettings(undefined).fastPath.enabled).toBe(true);
    expect(resolveDataAgentSettings({ fastPath: { enabled: false } }).fastPath.enabled).toBe(false);
    expect(dataAgentSettingsPatchSchema.safeParse({ fastPath: { enabled: false } }).success).toBe(true);
    expect(dataAgentSettingsSchema.safeParse({ fastPath: { enabled: 'no' } }).success).toBe(false);
  });

  it('validates the value index block (DA2.14)', () => {
    expect(resolveDataAgentSettings({ valueIndex: { enabled: false } }).valueIndex).toEqual({
      ...valueIndex,
      enabled: false,
    });
    expect(dataAgentSettingsSchema.safeParse({ valueIndex: { maxValuesPerField: 0 } }).success).toBe(false);
    expect(dataAgentSettingsSchema.safeParse({ valueIndex: { maxFieldsPerOntology: 2001 } }).success).toBe(false);
    expect(dataAgentSettingsSchema.safeParse({ valueIndex: { denyPatterns: ['(unclosed'] } }).success).toBe(false);
  });

  it('holds the conversation context budget (DA2.16)', () => {
    expect(resolveDataAgentSettings({ conversation: { contextBudgetTokens: 2000 } }).conversation).toEqual({
      contextBudgetTokens: 2000,
      historyMessages: 10,
    });
    expect(() => dataAgentSettingsSchema.parse({ conversation: { contextBudgetTokens: 999 } })).toThrow();
    expect(() => dataAgentSettingsSchema.parse({ conversation: { contextBudgetTokens: 50001 } })).toThrow();
  });

  it('holds the number of messages read as history: 10 by default, 10 to 50, whole (#1107)', () => {
    expect(resolveDataAgentSettings(undefined).conversation.historyMessages).toBe(10);
    for (const historyMessages of [10, 30, 50]) {
      expect(resolveDataAgentSettings({ conversation: { historyMessages } }).conversation).toEqual({
        contextBudgetTokens: 6000,
        historyMessages,
      });
      expect(dataAgentSettingsPatchSchema.safeParse({ conversation: { historyMessages } }).success).toBe(true);
    }
    for (const historyMessages of [9, 51, 10.5, '20']) {
      expect(dataAgentSettingsSchema.safeParse({ conversation: { historyMessages } }).success).toBe(false);
      expect(dataAgentSettingsPatchSchema.safeParse({ conversation: { historyMessages } }).success).toBe(false);
    }
  });
});

describe('dataAgent guards settings (epic #166)', () => {
  it('defaults every guard', () => {
    expect(guardsSettingsSchema.parse({})).toEqual(guards);
    expect(DEFAULT_GUARD_SETTINGS).toEqual(guards);
    expect(resolveDataAgentSettings(undefined).guards).toEqual(guards);
  });

  it('fills defaults around a partial guards object', () => {
    expect(
      resolveDataAgentSettings({ guards: { emptyResultProbe: { maxFilters: 2 }, answerNumbers: { enabled: true } } })
        .guards,
    ).toEqual({
      ...guards,
      emptyResultProbe: { enabled: true, maxFilters: 2 },
      answerNumbers: { enabled: true },
    });
  });

  it('rejects an invalid maxFilters', () => {
    expect(guardsSettingsSchema.safeParse({ emptyResultProbe: { maxFilters: 0 } }).success).toBe(false);
    expect(guardsSettingsSchema.safeParse({ emptyResultProbe: { maxFilters: 11 } }).success).toBe(false);
    expect(guardsSettingsSchema.safeParse({ emptyResultProbe: { maxFilters: 2.5 } }).success).toBe(false);
    expect(dataAgentSettingsPatchSchema.safeParse({ guards: { emptyResultProbe: { maxFilters: 11 } } }).success).toBe(
      false,
    );
  });

  it('the patch schema accepts a partial guard without filling defaults', () => {
    const parsed = dataAgentSettingsPatchSchema.parse({ guards: { emptyResultProbe: { maxFilters: 3 } } });
    expect(parsed.guards).toEqual({ emptyResultProbe: { maxFilters: 3 } });
    expect(dataAgentSettingsPatchSchema.safeParse({ guards: { information: { enabled: 'no' } } }).success).toBe(false);
  });

  it('merges a patch one guard at a time, keeping the other keys', () => {
    const current = { ...guards, emptyResultProbe: { enabled: false, maxFilters: 4 } };
    expect(mergeGuardSettings(current, { emptyResultProbe: { maxFilters: 3 } })).toEqual({
      ...guards,
      emptyResultProbe: { enabled: false, maxFilters: 3 },
    });
    expect(mergeGuardSettings(current, undefined)).toEqual(current);
  });
});

describe('source changes guard settings (OD.17, #585)', () => {
  it('the datasets-only guard is on by default and is switched alone (#736)', () => {
    expect(resolveDataAgentSettings({ guards: {} }).guards.datasetsOnly).toEqual({ enabled: true });
    const parsed = dataAgentSettingsPatchSchema.parse({ guards: { datasetsOnly: { enabled: false } } });
    expect(parsed.guards).toEqual({ datasetsOnly: { enabled: false } });
    expect(mergeGuardSettings(guards, parsed.guards)).toEqual({ ...guards, datasetsOnly: { enabled: false } });
    expect(guardsSettingsSchema.safeParse({ datasetsOnly: { enabled: 'no' } }).success).toBe(false);
  });

  it('period coverage is on by default and can be switched off (#855)', () => {
    expect(resolveDataAgentSettings({ guards: {} }).guards.periodCoverage).toEqual({ enabled: true });
    const parsed = dataAgentSettingsPatchSchema.parse({ guards: { periodCoverage: { enabled: false } } });
    expect(mergeGuardSettings(guards, parsed.guards)).toEqual({ ...guards, periodCoverage: { enabled: false } });
    expect(guardsSettingsSchema.safeParse({ periodCoverage: { enabled: 'no' } }).success).toBe(false);
  });

  const patch = (sourceChanges: unknown) => dataAgentSettingsPatchSchema.safeParse({ guards: { sourceChanges } });

  it('is off by default with a diagnosis age limit of 48 hours', () => {
    expect(resolveDataAgentSettings(undefined).guards.sourceChanges).toEqual({ enabled: false, maxAgeHours: 48 });
    expect(resolveDataAgentSettings({ guards: { sourceChanges: { enabled: true } } }).guards.sourceChanges).toEqual({
      enabled: true,
      maxAgeHours: 48,
    });
  });

  it.each([1, 48, 720])('accepts maxAgeHours %s', (maxAgeHours) => {
    expect(guardsSettingsSchema.safeParse({ sourceChanges: { maxAgeHours } }).success).toBe(true);
    expect(patch({ maxAgeHours }).success).toBe(true);
  });

  it.each([0, -1, 721, 2.5, '48', null])('refuses maxAgeHours %s', (maxAgeHours) => {
    expect(guardsSettingsSchema.safeParse({ sourceChanges: { maxAgeHours } }).success).toBe(false);
    expect(patch({ maxAgeHours }).success).toBe(false);
  });

  it('refuses a switch that is not a boolean', () => {
    expect(guardsSettingsSchema.safeParse({ sourceChanges: { enabled: 'yes' } }).success).toBe(false);
    expect(patch({ enabled: 1 }).success).toBe(false);
  });

  it('a patch of one key fills no default and keeps the other key when merged', () => {
    const parsed = dataAgentSettingsPatchSchema.parse({ guards: { sourceChanges: { maxAgeHours: 6 } } });
    expect(parsed.guards).toEqual({ sourceChanges: { maxAgeHours: 6 } });
    const current = { ...guards, sourceChanges: { enabled: true, maxAgeHours: 48 } };
    expect(mergeGuardSettings(current, parsed.guards)).toEqual({ ...guards, sourceChanges: { enabled: true, maxAgeHours: 6 } });
  });
});

describe('suggestions settings (DA4.22)', () => {
  it('defaults on, accepts a partial patch and refuses a wrong type', () => {
    expect(resolveDataAgentSettings(undefined).suggestions).toEqual({ enabled: true });
    expect(resolveDataAgentSettings({ suggestions: { enabled: false } }).suggestions).toEqual({ enabled: false });
    expect(dataAgentSettingsPatchSchema.parse({ suggestions: { enabled: false } }).suggestions).toEqual({ enabled: false });
    expect(dataAgentSettingsPatchSchema.parse({}).suggestions).toBeUndefined();
    expect(dataAgentSettingsPatchSchema.safeParse({ suggestions: { enabled: 'no' } }).success).toBe(false);
  });
});

describe('metric conformance and evidence settings (DA4.4)', () => {
  it('defaults the guard on, its repair off and the prompt block off', () => {
    const resolved = resolveDataAgentSettings(undefined);
    expect(resolved.guards.metricConformance).toEqual({ enabled: true, repair: false });
    expect(resolved.evidence).toEqual({ inPrompt: false });
  });

  it('accepts partial patches and refuses wrong types', () => {
    expect(dataAgentSettingsPatchSchema.parse({ guards: { metricConformance: { repair: true } } }).guards).toEqual({
      metricConformance: { repair: true },
    });
    expect(dataAgentSettingsPatchSchema.parse({ evidence: { inPrompt: true } }).evidence).toEqual({ inPrompt: true });
    expect(dataAgentSettingsPatchSchema.safeParse({ guards: { metricConformance: { enabled: 'yes' } } }).success).toBe(false);
    expect(dataAgentSettingsPatchSchema.safeParse({ evidence: { inPrompt: 1 } }).success).toBe(false);
    expect(mergeGuardSettings(guards, { metricConformance: { repair: true } }).metricConformance).toEqual({
      enabled: true,
      repair: true,
    });
  });
});

describe('dataAgent.guards.partialAnswer (BF.6, #1233)', () => {
  it('observes by default, also over settings stored before it and over a block that cannot be read', () => {
    expect(resolveDataAgentSettings(undefined).guards.partialAnswer).toEqual({ mode: 'observe' });
    expect(resolveDataAgentSettings({ guards: { periodCoverage: { enabled: false } } }).guards.partialAnswer).toEqual({ mode: 'observe' });
    expect(resolveDataAgentSettings({ guards: { partialAnswer: { mode: 'yes' } } }).guards.partialAnswer).toEqual({ mode: 'observe' });
  });

  it('takes three modes and nothing else', () => {
    for (const mode of ['off', 'observe', 'on']) {
      expect(dataAgentSettingsPatchSchema.parse({ guards: { partialAnswer: { mode } } }).guards).toEqual({ partialAnswer: { mode } });
    }
    expect(dataAgentSettingsPatchSchema.safeParse({ guards: { partialAnswer: { mode: true } } }).success).toBe(false);
    expect(mergeGuardSettings(guards, { partialAnswer: { mode: 'on' } })).toEqual({ ...guards, partialAnswer: { mode: 'on' } });
    expect(mergeGuardSettings({ ...guards, partialAnswer: { mode: 'on' } }, { requirementsCheck: { enabled: true } }).partialAnswer.mode).toBe('on');
  });
});

describe('benchmarks settings schema (epic #237)', () => {
  const defaults = {
    enabled: true,
    defaultTrials: 3,
    defaultBudgetUsd: 20,
    trialTimeoutSeconds: 180,
    healthMaxErrorRate: 0.05,
    maxArms: 6,
  };

  it('fills defaults; old rows without the block still parse', () => {
    expect(resolveBenchmarksSettings(undefined)).toEqual(defaults);
    expect(resolveBenchmarksSettings({ defaultTrials: 5 })).toEqual({ ...defaults, defaultTrials: 5 });
    expect(systemSettingsSchema.parse({ ui: { allowUserThemeOverride: true }, features: {} }).benchmarks).toBeUndefined();
  });

  it('enforces bounds', () => {
    expect(benchmarksSettingsSchema.safeParse({ defaultTrials: 0 }).success).toBe(false);
    expect(benchmarksSettingsSchema.safeParse({ defaultTrials: 11 }).success).toBe(false);
    expect(benchmarksSettingsSchema.safeParse({ defaultTrials: 10 }).success).toBe(true);
    expect(benchmarksSettingsSchema.safeParse({ defaultTrials: 1.5 }).success).toBe(false);
    expect(benchmarksSettingsSchema.safeParse({ defaultBudgetUsd: -1 }).success).toBe(false);
    expect(benchmarksSettingsSchema.safeParse({ healthMaxErrorRate: 1.1 }).success).toBe(false);
    expect(benchmarksSettingsSchema.safeParse({ maxArms: 0 }).success).toBe(false);
    expect(benchmarksSettingsSchema.safeParse({ trialTimeoutSeconds: 0 }).success).toBe(false);
  });

  it('accepts price overrides and rejects invalid ones', () => {
    const prices = [
      { provider: 'openai', model: 'gpt-x', inputPerMTok: 2.5, cachedInputPerMTok: 1.25, outputPerMTok: 10 },
      { provider: 'anthropic', model: 'claude-x', inputPerMTok: 3, outputPerMTok: 15 },
    ];
    expect(resolveBenchmarksSettings({ prices }).prices).toEqual(prices);
    expect(benchmarksSettingsSchema.safeParse({ prices: [{ provider: 'p', model: 'm', inputPerMTok: -1, outputPerMTok: 1 }] }).success).toBe(false);
    expect(benchmarksSettingsSchema.safeParse({ prices: [{ provider: 'p', model: 'm', inputPerMTok: 1 }] }).success).toBe(false);
  });

  it('an invalid stored block falls back to defaults; the patch form is partial', () => {
    expect(resolveBenchmarksSettings({ defaultTrials: 99 })).toEqual(defaults);
    expect(benchmarksSettingsPatchSchema.parse({ maxArms: 4 })).toEqual({ maxArms: 4 });
  });

  it('is kept by the system settings schema', () => {
    const parsed = systemSettingsSchema.parse({
      ui: { allowUserThemeOverride: true },
      features: {},
      benchmarks: { defaultTrials: 2 },
    });
    expect(parsed.benchmarks).toEqual({ ...defaults, defaultTrials: 2 });
  });
});

describe('auth.password settings schema (AUTH.8, epic #381)', () => {
  const defaults = { enabled: false, minLength: 12, blockCommon: true, lockoutThreshold: 5, lockoutMinutes: 15 };

  it('enabled (#477): boolean, default false, kept when stored; the PUT input form has no default', () => {
    expect(resolvePasswordSettings({ auth: { password: { enabled: true } } })).toEqual({ ...defaults, enabled: true });
    expect(passwordSettingsSchema.safeParse({ enabled: 'yes' }).success).toBe(false);
    expect(authSettingsInputSchema.parse({ password: { minLength: 14 } }).password.enabled).toBeUndefined();
    expect(authSettingsInputSchema.parse({ password: { enabled: true } }).password.enabled).toBe(true);
    expect(authSettingsPatchSchema.parse({ password: { minLength: 14 } })).toEqual({ password: { minLength: 14 } });
  });

  it('fills defaults', () => {
    expect(passwordSettingsSchema.parse({})).toEqual(defaults);
    expect(authSettingsSchema.parse({})).toEqual({ password: defaults });
    expect(resolveAuthSettings(undefined)).toEqual({ password: defaults });
    expect(resolvePasswordSettings(undefined)).toEqual(defaults);
  });

  it('old rows without the block still parse and resolve to defaults', () => {
    const legacy = { ui: { allowUserThemeOverride: true }, features: {} };
    expect(systemSettingsSchema.parse(legacy).auth).toBeUndefined();
    expect(resolvePasswordSettings(legacy)).toEqual(defaults);
    expect(resolvePasswordSettings({ ...legacy, auth: {} })).toEqual(defaults);
    expect(resolvePasswordSettings({ ...legacy, auth: null })).toEqual(defaults);
    expect(resolvePasswordSettings(null)).toEqual(defaults);
    expect(resolvePasswordSettings('garbage')).toEqual(defaults);
  });

  it('a partial stored block keeps its keys and fills the rest', () => {
    expect(resolvePasswordSettings({ auth: { password: { minLength: 20 } } })).toEqual({ ...defaults, minLength: 20 });
    expect(resolveAuthSettings({ password: { blockCommon: false } })).toEqual({ password: { ...defaults, blockCommon: false } });
  });

  it('an invalid stored block falls back to defaults', () => {
    expect(resolvePasswordSettings({ auth: { password: { minLength: 4 } } })).toEqual(defaults);
    expect(resolvePasswordSettings({ auth: { password: { lockoutMinutes: 'x' } } })).toEqual(defaults);
  });

  it.each([
    ['minLength', 8, 128],
    ['lockoutThreshold', 3, 20],
    ['lockoutMinutes', 1, 1440],
  ] as const)('enforces the bounds of %s (%i-%i, integer)', (key, min, max) => {
    expect(passwordSettingsSchema.safeParse({ [key]: min }).success).toBe(true);
    expect(passwordSettingsSchema.safeParse({ [key]: max }).success).toBe(true);
    expect(passwordSettingsSchema.safeParse({ [key]: min - 1 }).success).toBe(false);
    expect(passwordSettingsSchema.safeParse({ [key]: max + 1 }).success).toBe(false);
    expect(passwordSettingsSchema.safeParse({ [key]: min + 0.5 }).success).toBe(false);
  });

  it('blockCommon is a boolean', () => {
    expect(passwordSettingsSchema.safeParse({ blockCommon: false }).success).toBe(true);
    expect(passwordSettingsSchema.safeParse({ blockCommon: 'yes' }).success).toBe(false);
  });

  it('the patch form is partial and adds no defaults', () => {
    expect(authSettingsPatchSchema.parse({ password: { lockoutThreshold: 10 } })).toEqual({ password: { lockoutThreshold: 10 } });
    expect(authSettingsPatchSchema.parse({})).toEqual({});
    expect(authSettingsPatchSchema.safeParse({ password: { minLength: 129 } }).success).toBe(false);
  });

  it('the system settings DTOs accept the block and enforce the bounds', () => {
    const base = { ui: { allowUserThemeOverride: true }, features: {} };
    // `enabled` has no default in the PUT body: absent keeps the stored value (#477).
    const { enabled: _enabled, ...withoutSwitch } = defaults;
    expect(updateSystemSettingsSchema.parse({ ...base, auth: { password: {} } }).auth).toEqual({ password: withoutSwitch });
    expect(updateSystemSettingsSchema.safeParse({ ...base, auth: { password: { lockoutMinutes: 0 } } }).success).toBe(false);
    expect(patchSystemSettingsSchema.parse({ auth: { password: { minLength: 14 } } })).toEqual({ auth: { password: { minLength: 14 } } });
    expect(patchSystemSettingsSchema.safeParse({ auth: { password: { lockoutThreshold: 21 } } }).success).toBe(false);
    expect(systemSettingsSchema.parse({ ...base, auth: { password: { minLength: 9 } } }).auth).toEqual({ password: { ...defaults, minLength: 9 } });
  });
});

describe('dataAgent activity and model call time limit settings (DA5.1, #471)', () => {
  it('defaults: activity on, slow after 30 s, summaries off, 120 s per call', () => {
    const s = resolveDataAgentSettings(undefined);
    expect(s.activity).toEqual({ enabled: true, slowCallSeconds: 30, reasoningSummary: { enabled: false } });
    expect(s.llm).toEqual({ callTimeoutSeconds: 120, callMaxSeconds: 300, degenerateOutputChars: 4000, maxOutputTokens: 16000 });
  });

  it('enforces the bounds: slowCallSeconds 5-600, callTimeoutSeconds 0 or 10-1800', () => {
    expect(() => dataAgentSettingsSchema.parse({ activity: { slowCallSeconds: 4 } })).toThrow();
    expect(() => dataAgentSettingsSchema.parse({ activity: { slowCallSeconds: 601 } })).toThrow();
    expect(dataAgentSettingsSchema.parse({ llm: { callTimeoutSeconds: 0 } }).llm.callTimeoutSeconds).toBe(0);
    expect(dataAgentSettingsSchema.parse({ llm: { callTimeoutSeconds: 10 } }).llm.callTimeoutSeconds).toBe(10);
    expect(dataAgentSettingsSchema.parse({ llm: { callTimeoutSeconds: 1800 } }).llm.callTimeoutSeconds).toBe(1800);
    expect(() => dataAgentSettingsSchema.parse({ llm: { callTimeoutSeconds: 5 } })).toThrow();
    expect(() => dataAgentSettingsSchema.parse({ llm: { callTimeoutSeconds: 1801 } })).toThrow();
  });

  it('the patch schema takes one key without filling defaults', () => {
    expect(dataAgentSettingsPatchSchema.parse({ activity: { reasoningSummary: { enabled: true } } }).activity).toEqual({
      reasoningSummary: { enabled: true },
    });
    expect(dataAgentSettingsPatchSchema.parse({ llm: { callTimeoutSeconds: 0 } }).llm).toEqual({ callTimeoutSeconds: 0 });
  });

  it('maxOutputTokens (DA6.1, #845): 16,000 by default, 0 or 1,000-128,000, patched on its own', () => {
    for (const [maxOutputTokens, ok] of [[0, true], [1000, true], [128000, true], [500, false], [200000, false], [1500.5, false], [-1, false]] as const) {
      expect(dataAgentSettingsSchema.safeParse({ llm: { maxOutputTokens } }).success).toBe(ok);
      expect(dataAgentSettingsPatchSchema.safeParse({ llm: { maxOutputTokens } }).success).toBe(ok);
    }
    expect(dataAgentSettingsPatchSchema.parse({ llm: { maxOutputTokens: 8000 } }).llm).toEqual({ maxOutputTokens: 8000 });
  });

  it('callMaxSeconds and degenerateOutputChars (DA6.2, #846): bounds, and patched on their own', () => {
    const cases = {
      callMaxSeconds: [[0, true], [30, true], [3600, true], [29, false], [3601, false], [60.5, false], [-1, false]],
      degenerateOutputChars: [[0, true], [500, true], [100000, true], [499, false], [100001, false], [600.5, false], [-1, false]],
    } as const;
    for (const [key, values] of Object.entries(cases)) {
      for (const [value, ok] of values) {
        expect(dataAgentSettingsSchema.safeParse({ llm: { [key]: value } }).success).toBe(ok);
        expect(dataAgentSettingsPatchSchema.safeParse({ llm: { [key]: value } }).success).toBe(ok);
      }
      expect(dataAgentSettingsPatchSchema.parse({ llm: { [key]: 1000 } }).llm).toEqual({ [key]: 1000 });
    }
  });
});

describe('dataAgent.diagnostics settings (DIAG.3, #517)', () => {
  it('is on by default, also for a stored block that predates the key', () => {
    expect(resolveDataAgentSettings(undefined).diagnostics).toEqual({ enabled: true, retentionDays: 90 });
    expect(resolveDataAgentSettings({ grounding: { maxDatasets: 5 } }).diagnostics).toEqual({ enabled: true, retentionDays: 90 });
  });

  it('keeps a stored switch-off', () => {
    expect(resolveDataAgentSettings({ diagnostics: { enabled: false } }).diagnostics).toEqual({ enabled: false, retentionDays: 90 });
    expect(dataAgentSettingsSchema.parse({ diagnostics: { enabled: false } }).diagnostics).toEqual({
      enabled: false,
      retentionDays: 90,
    });
  });

  it('PATCH accepts the block, adds no default to an empty one and rejects a non-boolean', () => {
    expect(dataAgentSettingsPatchSchema.parse({ diagnostics: { enabled: false } })).toEqual({
      diagnostics: { enabled: false },
    });
    expect(dataAgentSettingsPatchSchema.parse({ diagnostics: {} })).toEqual({ diagnostics: {} });
    expect(dataAgentSettingsPatchSchema.safeParse({ diagnostics: { enabled: 'no' } }).success).toBe(false);
  });
});

describe('dataAgent.diagnostics.retentionDays (DIAG.5, #519)', () => {
  const stored = (retentionDays: unknown) => dataAgentSettingsSchema.safeParse({ diagnostics: { retentionDays } });
  const patch = (retentionDays: unknown) => dataAgentSettingsPatchSchema.safeParse({ diagnostics: { retentionDays } });

  it('defaults to 90, also for a stored block that only has the switch', () => {
    expect(resolveDataAgentSettings(undefined).diagnostics.retentionDays).toBe(90);
    expect(dataAgentSettingsSchema.parse({ diagnostics: { enabled: false } }).diagnostics.retentionDays).toBe(90);
    expect(DIAGNOSTICS_RETENTION_DAYS_DEFAULT).toBe(90);
  });

  it.each([0, 7, 90, 3650])('accepts %s in the stored and the patch schema', (days) => {
    expect(stored(days).success).toBe(true);
    expect(patch(days).success).toBe(true);
    expect(resolveDataAgentSettings({ diagnostics: { retentionDays: days } }).diagnostics.retentionDays).toBe(days);
  });

  it.each([1, 6, 3651, -1, -90, 7.5, 90.1, '90', null, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects %s in the stored and the patch schema',
    (days) => {
      expect(stored(days).success).toBe(false);
      expect(patch(days).success).toBe(false);
    },
  );

  it('PATCH keeps only what was sent: no default is added', () => {
    expect(dataAgentSettingsPatchSchema.parse({ diagnostics: { retentionDays: 0 } })).toEqual({
      diagnostics: { retentionDays: 0 },
    });
    expect(dataAgentSettingsPatchSchema.parse({ diagnostics: { enabled: true } })).toEqual({
      diagnostics: { enabled: true },
    });
  });
});
