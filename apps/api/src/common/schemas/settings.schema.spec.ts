import {
  DEFAULT_VALUE_INDEX_DENY_PATTERNS,
  dataAgentSettingsSchema,
  dataAgentSettingsPatchSchema,
  mcpSettingsSchema,
  resolveDataAgentSettings,
  resolveMcpSettings,
  systemSettingsSchema,
} from './settings.schema';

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

describe('dataAgent settings schema (DA2.6)', () => {
  const valueIndex = {
    enabled: true,
    maxValuesPerField: 1000,
    maxFieldsPerOntology: 200,
    denyPatterns: [...DEFAULT_VALUE_INDEX_DENY_PATTERNS],
  };
  const defaults = {
    grounding: { maxDatasets: 12, schemaTokenBudget: 30000 },
    conversation: { contextBudgetTokens: 6000 },
    valueIndex,
    verifiedQueries: { threshold: 0.75, maxExamples: 3 },
    fastPath: { enabled: true },
  };

  it('fills defaults, and old settings rows without dataAgent still parse', () => {
    expect(resolveDataAgentSettings(undefined)).toEqual(defaults);
    expect(resolveDataAgentSettings({ grounding: { maxDatasets: 5 } })).toEqual({
      grounding: { maxDatasets: 5, schemaTokenBudget: 30000 },
      conversation: { contextBudgetTokens: 6000 },
      valueIndex,
      verifiedQueries: defaults.verifiedQueries,
      fastPath: { enabled: true },
    });
    expect(systemSettingsSchema.parse({ ui: { allowUserThemeOverride: true }, features: {} }).dataAgent).toBeUndefined();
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
      conversation: { contextBudgetTokens: 6000 },
      valueIndex,
      verifiedQueries: defaults.verifiedQueries,
      fastPath: { enabled: true },
    });
    expect(() => dataAgentSettingsSchema.parse({ grounding: { maxDatasets: 51 } })).toThrow();
    expect(() => dataAgentSettingsSchema.parse({ verifiedQueries: { threshold: 1.5 } })).toThrow();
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
    });
    expect(() => dataAgentSettingsSchema.parse({ conversation: { contextBudgetTokens: 999 } })).toThrow();
    expect(() => dataAgentSettingsSchema.parse({ conversation: { contextBudgetTokens: 50001 } })).toThrow();
  });
});
