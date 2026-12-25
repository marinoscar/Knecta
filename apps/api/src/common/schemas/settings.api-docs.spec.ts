import {
  apiDocsSettingsPatchSchema,
  resolveApiDocsSettings,
  systemSettingsSchema,
} from './settings.schema';

describe('apiDocs settings (#808)', () => {
  it.each([undefined, null, {}])('is on when nothing is stored (%p)', (raw) => {
    expect(resolveApiDocsSettings(raw)).toEqual({ enabled: true });
  });

  it.each([true, false])('keeps a stored %p', (enabled) => {
    expect(resolveApiDocsSettings({ enabled })).toEqual({ enabled });
  });

  it.each([{ enabled: 'false' }, { enabled: null }, 'off', false])('is off for an invalid stored block (%p)', (raw) => {
    expect(resolveApiDocsSettings(raw)).toEqual({ enabled: false });
  });

  it('an empty patch sets nothing', () => {
    expect(apiDocsSettingsPatchSchema.parse({})).toEqual({});
  });

  it('is optional in the stored settings', () => {
    const base = { ui: { allowUserThemeOverride: true }, features: {} };
    expect(systemSettingsSchema.parse(base).apiDocs).toBeUndefined();
    expect(systemSettingsSchema.parse({ ...base, apiDocs: {} }).apiDocs).toEqual({ enabled: true });
  });
});
