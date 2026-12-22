import { ExecutionContext, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import configuration from '../config/configuration';
import {
  LEGACY_PASSWORD_VARIABLE_WARNING,
  isAnySsoProviderEnabled,
  isPasswordSignInForced,
  legacyPasswordVariableWarning,
} from './sign-in-methods';
import { AuthService } from './auth.service';
import { PasswordSignInService } from './password/password-sign-in.service';
import { AuthController } from './auth.controller';
import { GoogleOAuthGuard } from './guards/google-oauth.guard';
import { MicrosoftOAuthGuard } from './guards/microsoft-oauth.guard';

/**
 * Epic #381, AUTH.2 and #477: Google and Microsoft are environment variables;
 * email and password sign-in is the `auth.password.enabled` setting, forced on
 * when no single sign-on provider is configured. GET /api/auth/providers
 * reports what is on.
 *
 * These tests build the real configuration from environment variables, so
 * they cover the path from `.env` to the providers response.
 */

const AUTH_ENV_KEYS = [
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_CALLBACK_URL',
  'MICROSOFT_CLIENT_ID',
  'MICROSOFT_CLIENT_SECRET',
  'MICROSOFT_CALLBACK_URL',
  'AUTH_PASSWORD_ENABLED',
  'INITIAL_ADMIN_AUTH',
  'INITIAL_ADMIN_PASSWORD',
] as const;

const GOOGLE = {
  GOOGLE_CLIENT_ID: 'g-id',
  GOOGLE_CLIENT_SECRET: 'g-secret',
  GOOGLE_CALLBACK_URL: 'http://localhost/api/auth/google/callback',
};
const MICROSOFT = {
  MICROSOFT_CLIENT_ID: 'm-id',
  MICROSOFT_CLIENT_SECRET: 'm-secret',
  MICROSOFT_CALLBACK_URL: 'http://localhost/api/auth/microsoft/callback',
};

describe('sign-in methods', () => {
  const saved: Record<string, string | undefined> = {};
  // configuration() also writes DATABASE_URL; put it back afterwards.
  let savedDatabaseUrl: string | undefined;

  beforeEach(() => {
    savedDatabaseUrl = process.env.DATABASE_URL;
    for (const key of AUTH_ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = savedDatabaseUrl;
    for (const key of AUTH_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  /** A ConfigService built from the real configuration over the given env. */
  function configFor(env: Record<string, string>): ConfigService {
    Object.assign(process.env, env);
    return new ConfigService(configuration());
  }

  /** What GET /api/auth/providers returns for the given env and stored setting. */
  async function providersFor(env: Record<string, string>, setting = false) {
    const config = configFor(env);
    const systemSettings = { getPasswordSignInSetting: jest.fn().mockResolvedValue(setting) };
    const passwordSignIn = new PasswordSignInService(config, systemSettings as any);
    const service = new AuthService(
      {} as any,
      {} as any,
      config,
      {} as any,
      {} as any,
      undefined,
      passwordSignIn,
    );
    const controller = new AuthController(service, config);
    return (await controller.getProviders()).data;
  }

  describe('the providers response per combination', () => {
    it('no single sign-on: password sign-in is forced on, setting off', async () => {
      const config = configFor({});
      expect(isAnySsoProviderEnabled(config)).toBe(false);
      expect(isPasswordSignInForced(config)).toBe(true);
      expect(await providersFor({}, false)).toEqual({
        providers: [],
        password: { enabled: true },
      });
    });

    it('Google only, setting off', async () => {
      expect(isPasswordSignInForced(configFor(GOOGLE))).toBe(false);
      expect(await providersFor(GOOGLE)).toEqual({
        providers: [{ name: 'google', enabled: true }],
        password: { enabled: false },
      });
    });

    it('Google and the setting on', async () => {
      expect(await providersFor(GOOGLE, true)).toEqual({
        providers: [{ name: 'google', enabled: true }],
        password: { enabled: true },
      });
    });

    it('Microsoft only', async () => {
      expect(await providersFor(MICROSOFT)).toEqual({
        providers: [{ name: 'microsoft', enabled: true }],
        password: { enabled: false },
      });
    });

    it('all three', async () => {
      expect(await providersFor({ ...GOOGLE, ...MICROSOFT }, true)).toEqual({
        providers: [
          { name: 'google', enabled: true },
          { name: 'microsoft', enabled: true },
        ],
        password: { enabled: true },
      });
    });

    it('a client id without its secret does not count: password sign-in is forced on', async () => {
      const env = { GOOGLE_CLIENT_ID: 'g-id', MICROSOFT_CLIENT_SECRET: 'm-secret' };
      expect(isPasswordSignInForced(configFor(env))).toBe(true);
      expect((await providersFor(env)).password).toEqual({ enabled: true });
    });

    it('an unchanged existing .env (Google set, nothing new) behaves as before', async () => {
      const config = configFor(GOOGLE);
      expect(config.get('auth.password.enabled')).toBeUndefined();
      expect(config.get('auth.initialAdmin.method')).toBe('sso');
      expect(config.get('auth.initialAdmin.password')).toBeUndefined();
      const data = await providersFor(GOOGLE);
      // Same array as before epic #381; `password` is only added next to it.
      expect(data.providers).toEqual([{ name: 'google', enabled: true }]);
      expect(data.password).toEqual({ enabled: false });
    });
  });

  describe('the retired AUTH_PASSWORD_ENABLED variable', () => {
    it('is not read: a set value does not switch password sign-in on', async () => {
      expect((await providersFor({ ...GOOGLE, AUTH_PASSWORD_ENABLED: 'true' })).password).toEqual({
        enabled: false,
      });
    });

    it('only produces a start-up warning naming Administration → Authentication', () => {
      expect(legacyPasswordVariableWarning({ AUTH_PASSWORD_ENABLED: 'true' })).toBe(
        LEGACY_PASSWORD_VARIABLE_WARNING,
      );
      expect(LEGACY_PASSWORD_VARIABLE_WARNING).toContain('Administration → Authentication');
      expect(legacyPasswordVariableWarning({ AUTH_PASSWORD_ENABLED: 'false' })).toBe(
        LEGACY_PASSWORD_VARIABLE_WARNING,
      );
      expect(legacyPasswordVariableWarning({})).toBeNull();
      expect(legacyPasswordVariableWarning({ AUTH_PASSWORD_ENABLED: ' ' })).toBeNull();
    });
  });

  describe('initial administrator settings', () => {
    it('reads INITIAL_ADMIN_AUTH and INITIAL_ADMIN_PASSWORD', () => {
      const config = configFor({ INITIAL_ADMIN_AUTH: 'password', INITIAL_ADMIN_PASSWORD: 'x' });
      expect(config.get('auth.initialAdmin.method')).toBe('password');
      expect(config.get('auth.initialAdmin.password')).toBe('x');
    });

    it('keeps an unknown INITIAL_ADMIN_AUTH so the bootstrap can refuse it', () => {
      const config = configFor({ INITIAL_ADMIN_AUTH: ' Magic ' });
      expect(config.get('auth.initialAdmin.method')).toBe('magic');
    });

    it('defaults INITIAL_ADMIN_AUTH to sso when unset or empty', () => {
      expect(configFor({ INITIAL_ADMIN_AUTH: '' }).get('auth.initialAdmin.method')).toBe('sso');
    });
  });

  describe('OAuth guards answer 404 when their provider is off', () => {
    const context = {
      switchToHttp: () => ({ getRequest: () => ({}), getResponse: () => ({}) }),
    } as unknown as ExecutionContext;

    it('Google route with Google off', () => {
      const guard = new GoogleOAuthGuard(configFor({}));
      expect(() => guard.canActivate(context)).toThrow(NotFoundException);
      try {
        guard.canActivate(context);
      } catch (error) {
        expect((error as NotFoundException).getStatus()).toBe(404);
        expect((error as NotFoundException).getResponse()).toEqual(
          expect.objectContaining({ code: 'NOT_FOUND' }),
        );
      }
    });

    it('Microsoft route with Microsoft off', () => {
      const guard = new MicrosoftOAuthGuard(configFor(GOOGLE));
      expect(() => guard.canActivate(context)).toThrow(NotFoundException);
    });

    it('Google route with Google on reaches Passport', async () => {
      const parent = Object.getPrototypeOf(GoogleOAuthGuard.prototype);
      const spy = jest.spyOn(parent, 'canActivate').mockResolvedValue(true);
      try {
        const guard = new GoogleOAuthGuard(configFor(GOOGLE));
        await expect(guard.canActivate(context)).resolves.toBe(true);
        expect(spy).toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });
  });
});
