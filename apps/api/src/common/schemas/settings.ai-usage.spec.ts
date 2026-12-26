import { aiUsageSettingsPatchSchema, aiUsageSettingsSchema, resolveAiUsageSettings, systemSettingsSchema } from './settings.schema';

const DEFAULTS = { defaultDailyTokenCap: null, warnAtPercent: 80, retentionDays: 365 };

describe('aiUsage settings (#991)', () => {
  it.each([undefined, null, {}, { warnAtPercent: 'high' }])('reads the defaults, with no cap, from %p', (raw) => {
    expect(resolveAiUsageSettings(raw)).toEqual(DEFAULTS);
  });

  it('fills the keys a stored block lacks', () => {
    expect(resolveAiUsageSettings({ defaultDailyTokenCap: 5000 })).toEqual({ ...DEFAULTS, defaultDailyTokenCap: 5000 });
  });

  it.each([
    ['defaultDailyTokenCap', [null, 1000, 2_000_000_000], [0, 999, 2_000_000_001, 1000.5, '5000']],
    ['warnAtPercent', [50, 95], [49, 96, 80.5, null]],
    ['retentionDays', [0, 7, 3650], [1, 6, 3651, 30.5, null]],
  ])('limits %s', (key, allowed, refused) => {
    for (const schema of [aiUsageSettingsSchema, aiUsageSettingsPatchSchema]) {
      for (const value of allowed) expect(schema.safeParse({ [key]: value })).toMatchObject({ success: true, data: { [key]: value } });
      for (const value of refused) expect(schema.safeParse({ [key]: value }).success).toBe(false);
    }
  });

  it('an empty patch sets nothing', () => {
    expect(aiUsageSettingsPatchSchema.parse({})).toEqual({});
  });

  it('is optional in the stored settings', () => {
    const base = { ui: { allowUserThemeOverride: true }, features: {} };
    expect(systemSettingsSchema.parse(base).aiUsage).toBeUndefined();
    expect(systemSettingsSchema.parse({ ...base, aiUsage: {} }).aiUsage).toEqual(DEFAULTS);
  });
});
