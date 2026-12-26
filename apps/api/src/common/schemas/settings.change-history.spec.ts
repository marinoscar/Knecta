import { changeHistorySettingsPatchSchema, changeHistorySettingsSchema, resolveChangeHistorySettings, systemSettingsSchema } from './settings.schema';

const DEFAULTS = { retentionDays: 365, fullCopyEvery: 25 };

describe('changeHistory settings (#1171)', () => {
  it.each([undefined, null, {}, { fullCopyEvery: 'often' }])('reads the defaults from %p', (raw) => {
    expect(resolveChangeHistorySettings(raw)).toEqual(DEFAULTS);
  });

  it('fills the keys a stored block lacks', () => {
    expect(resolveChangeHistorySettings({ retentionDays: 0 })).toEqual({ ...DEFAULTS, retentionDays: 0 });
  });

  it.each([
    ['retentionDays', [0, 30, 3650], [-1, 1, 29, 3651, 30.5, null, '30']],
    ['fullCopyEvery', [5, 200], [0, 4, 201, 5.5, null]],
  ])('limits %s', (key, allowed, refused) => {
    for (const schema of [changeHistorySettingsSchema, changeHistorySettingsPatchSchema]) {
      for (const value of allowed) expect(schema.safeParse({ [key]: value })).toMatchObject({ success: true, data: { [key]: value } });
      for (const value of refused) expect(schema.safeParse({ [key]: value }).success).toBe(false);
    }
  });

  it('an empty patch sets nothing', () => {
    expect(changeHistorySettingsPatchSchema.parse({})).toEqual({});
  });

  it('is optional in the stored settings', () => {
    const base = { ui: { allowUserThemeOverride: true }, features: {} };
    expect(systemSettingsSchema.parse(base).changeHistory).toBeUndefined();
    expect(systemSettingsSchema.parse({ ...base, changeHistory: {} }).changeHistory).toEqual(DEFAULTS);
  });
});
