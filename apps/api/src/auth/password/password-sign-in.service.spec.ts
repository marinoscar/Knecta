import { NotFoundException } from '@nestjs/common';
import { PASSWORD_SIGN_IN_CACHE_MS, PasswordSignInService } from './password-sign-in.service';
import { PasswordEnabledGuard } from './password-enabled.guard';

const GOOGLE = { 'google.clientId': 'gid', 'google.clientSecret': 'gsecret' };

function build(values: Record<string, unknown>, stored = false) {
  const config = { get: (key: string) => values[key] } as any;
  let setting = stored;
  const systemSettings = {
    getPasswordSignInSetting: jest.fn(async () => setting),
    setPasswordSignInSetting: jest.fn(async (enabled: boolean) => {
      const previous = setting;
      setting = enabled;
      return { previous, changed: previous !== enabled };
    }),
  };
  return { service: new PasswordSignInService(config, systemSettings as any), systemSettings };
}

describe('PasswordSignInService (#477)', () => {
  afterEach(() => jest.useRealTimers());

  it('without single sign-on: forced on whatever the setting, without reading it', async () => {
    const { service, systemSettings } = build({}, false);
    expect(service.isForced()).toBe(true);
    await expect(service.isEnabled()).resolves.toBe(true);
    expect(systemSettings.getPasswordSignInSetting).not.toHaveBeenCalled();
    await expect(service.getState()).resolves.toEqual({ enabled: true, setting: false, forced: true });
  });

  it('with single sign-on: follows the setting', async () => {
    const off = build(GOOGLE, false).service;
    await expect(off.isEnabled()).resolves.toBe(false);
    await expect(off.getState()).resolves.toEqual({ enabled: false, setting: false, forced: false });
    const on = build(GOOGLE, true).service;
    await expect(on.isEnabled()).resolves.toBe(true);
    await expect(on.getState()).resolves.toEqual({ enabled: true, setting: true, forced: false });
  });

  it('caches the setting briefly and reads it again after the cache time', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-21T12:00:00Z') });
    const { service, systemSettings } = build(GOOGLE, false);
    await service.isEnabled();
    await service.isEnabled();
    expect(systemSettings.getPasswordSignInSetting).toHaveBeenCalledTimes(1);
    jest.setSystemTime(Date.now() + PASSWORD_SIGN_IN_CACHE_MS + 1);
    await service.isEnabled();
    expect(systemSettings.getPasswordSignInSetting).toHaveBeenCalledTimes(2);
  });

  it('a change through setSetting applies at once (cache cleared)', async () => {
    const { service, systemSettings } = build(GOOGLE, false);
    await expect(service.isEnabled()).resolves.toBe(false);
    await expect(service.setSetting(true, 'u1')).resolves.toEqual({ previous: false, changed: true });
    expect(systemSettings.setPasswordSignInSetting).toHaveBeenCalledWith(true, 'u1');
    await expect(service.isEnabled()).resolves.toBe(true);
  });

  it('PasswordEnabledGuard answers 404 while it is effectively off, and passes when on', async () => {
    const off = new PasswordEnabledGuard(build(GOOGLE, false).service);
    await expect(off.canActivate()).rejects.toBeInstanceOf(NotFoundException);
    await expect(new PasswordEnabledGuard(build(GOOGLE, true).service).canActivate()).resolves.toBe(true);
    await expect(new PasswordEnabledGuard(build({}, false).service).canActivate()).resolves.toBe(true);
  });
});
