import { ExecutionContext, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import configuration from '../config/configuration';
import {
  NO_SIGN_IN_METHOD_MESSAGE,
  assertSignInMethodConfigured,
  getEnabledSignInMethods,
  parsePasswordEnabled,
} from './sign-in-methods';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { GoogleOAuthGuard } from './guards/google-oauth.guard';
import { MicrosoftOAuthGuard } from './guards/microsoft-oauth.guard';

/**
 * Epic #381, AUTH.2: every sign-in method is optional, the API refuses to
 * start with none, and GET /api/auth/providers reports what is on.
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
const PASSWORD = { AUTH_PASSWORD_ENABLED: 'true' };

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

  /** What GET /api/auth/providers returns for the given env. */
  async function providersFor(env: Record<string, string>) {
    const config = configFor(env);
    const service = new AuthService(
      {} as any,
      {} as any,
      config,
      {} as any,
      {} as any,
    );
    const controller = new AuthController(service, config);
    return (await controller.getProviders()).data;
  }

  describe('the providers response and the start-up check per combination', () => {
    it('password only', async () => {
      const config = configFor(PASSWORD);
      expect(getEnabledSignInMethods(config)).toEqual({
        google: false,
        microsoft: false,
        password: true,
      });
      expect(() => assertSignInMethodConfigured(getEnabledSignInMethods(config))).not.toThrow();
      expect(await providersFor(PASSWORD)).toEqual({
        providers: [],
        password: { enabled: true },
      });
    });

    it('Google only', async () => {
      const config = configFor(GOOGLE);
      expect(() => assertSignInMethodConfigured(getEnabledSignInMethods(config))).not.toThrow();
      expect(await providersFor(GOOGLE)).toEqual({
        providers: [{ name: 'google', enabled: true }],
        password: { enabled: false },
      });
    });

    it('Microsoft only', async () => {
      const config = configFor(MICROSOFT);
      expect(() => assertSignInMethodConfigured(getEnabledSignInMethods(config))).not.toThrow();
      expect(await providersFor(MICROSOFT)).toEqual({
        providers: [{ name: 'microsoft', enabled: true }],
        password: { enabled: false },
      });
    });

    it('all three', async () => {
      const env = { ...GOOGLE, ...MICROSOFT, ...PASSWORD };
      const config = configFor(env);
      expect(getEnabledSignInMethods(config)).toEqual({
        google: true,
        microsoft: true,
        password: true,
      });
      expect(() => assertSignInMethodConfigured(getEnabledSignInMethods(config))).not.toThrow();
      expect(await providersFor(env)).toEqual({
        providers: [
          { name: 'google', enabled: true },
          { name: 'microsoft', enabled: true },
        ],
        password: { enabled: true },
      });
    });

    it('none: start-up fails with the message naming the three ways to switch one on', () => {
      const config = configFor({});
      expect(() => assertSignInMethodConfigured(getEnabledSignInMethods(config))).toThrow(
        NO_SIGN_IN_METHOD_MESSAGE,
      );
      expect(NO_SIGN_IN_METHOD_MESSAGE).toBe(
        'No sign-in method is switched on. Set AUTH_PASSWORD_ENABLED=true, or GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET.',
      );
    });

    it('none: a client id without its secret does not count', () => {
      const config = configFor({ GOOGLE_CLIENT_ID: 'g-id', MICROSOFT_CLIENT_SECRET: 'm-secret' });
      expect(() => assertSignInMethodConfigured(getEnabledSignInMethods(config))).toThrow(
        NO_SIGN_IN_METHOD_MESSAGE,
      );
    });

    it('an unchanged existing .env (Google set, nothing new) behaves as before', async () => {
      const config = configFor(GOOGLE);
      expect(config.get('auth.password.enabled')).toBe(false);
      expect(config.get('auth.initialAdmin.method')).toBe('sso');
      expect(config.get('auth.initialAdmin.password')).toBeUndefined();
      const data = await providersFor(GOOGLE);
      // Same array as before epic #381; `password` is only added next to it.
      expect(data.providers).toEqual([{ name: 'google', enabled: true }]);
      expect(data.password).toEqual({ enabled: false });
    });
  });

  describe('AUTH_PASSWORD_ENABLED parsing', () => {
    it.each([
      ['true', true],
      ['TRUE', true],
      [' 1 ', true],
      ['1', true],
      ['false', false],
      ['0', false],
      ['yes', false],
      ['', false],
      [undefined, false],
    ])('%p -> %p', (value, expected) => {
      expect(parsePasswordEnabled(value as string | undefined)).toBe(expected);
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
      const guard = new GoogleOAuthGuard(configFor(PASSWORD));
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
