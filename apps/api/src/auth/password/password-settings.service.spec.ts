import { PasswordSettingsService } from './password-settings.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';

const DEFAULTS = { enabled: false, minLength: 12, blockCommon: true, lockoutThreshold: 5, lockoutMinutes: 15 };

function serviceWith(settings: unknown) {
  const systemSettings = { getSettings: jest.fn().mockResolvedValue(settings) };
  return {
    service: new PasswordSettingsService(systemSettings as unknown as SystemSettingsService),
    systemSettings,
  };
}

describe('PasswordSettingsService (AUTH.8)', () => {
  it('returns the stored password settings', async () => {
    const stored = { enabled: false, minLength: 16, blockCommon: false, lockoutThreshold: 3, lockoutMinutes: 60 };
    const { service, systemSettings } = serviceWith({ ui: {}, features: {}, auth: { password: stored } });
    await expect(service.get()).resolves.toEqual(stored);
    expect(systemSettings.getSettings).toHaveBeenCalledTimes(1);
  });

  it('fills defaults when the block is missing (legacy rows)', async () => {
    const { service } = serviceWith({ ui: { allowUserThemeOverride: true }, features: {} });
    await expect(service.get()).resolves.toEqual(DEFAULTS);
  });

  it('fills missing keys of a partial block', async () => {
    const { service } = serviceWith({ auth: { password: { lockoutMinutes: 30 } } });
    await expect(service.get()).resolves.toEqual({ ...DEFAULTS, lockoutMinutes: 30 });
  });

  it('falls back to defaults for an invalid stored block', async () => {
    const { service } = serviceWith({ auth: { password: { minLength: 4 } } });
    await expect(service.get()).resolves.toEqual(DEFAULTS);
  });

  it('reads the setting on every call, so a change applies at once', async () => {
    const { service, systemSettings } = serviceWith({});
    systemSettings.getSettings
      .mockResolvedValueOnce({ auth: { password: { minLength: 12 } } })
      .mockResolvedValueOnce({ auth: { password: { minLength: 20 } } });
    expect((await service.get()).minLength).toBe(12);
    expect((await service.get()).minLength).toBe(20);
  });
});
