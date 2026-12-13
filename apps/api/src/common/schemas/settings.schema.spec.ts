import { mcpSettingsSchema, resolveMcpSettings, systemSettingsSchema } from './settings.schema';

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
