import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

// We need to mock before importing the module under test
const saveTokens = jest.fn<any>();
const written: string[] = [];
const write = (...args: unknown[]) => void written.push(args.join(' '));

jest.unstable_mockModule('inquirer', () => ({ default: { prompt: jest.fn() } }));
jest.unstable_mockModule('../../src/lib/auth-store.js', () => ({
  loadTokens: () => null,
  clearTokens: () => undefined,
  getUserFromToken: () => null,
  isTokenExpired: () => false,
  saveTokens,
}));
jest.unstable_mockModule('../../src/lib/config-store.js', () => ({
  isAppUrlConfigured: () => true,
  getAppUrl: () => 'http://localhost:8319',
  getApiUrl: () => 'http://localhost:8319/api',
  setAppUrl: () => undefined,
}));
jest.unstable_mockModule('../../src/lib/device-flow.js', () => ({ loginWithDeviceFlow: () => undefined }));
jest.unstable_mockModule('../../src/lib/api-client.js', () => ({ apiRequest: () => undefined, getCurrentUser: () => undefined }));
jest.unstable_mockModule('../../src/utils/output.js', () => ({
  info: write,
  success: write,
  keyValue: write,
  warn: write,
  error: write,
  blank: write,
}));

const NOW = 1_800_000_000_000;

describe('auth test-login', () => {
  let authTestLogin: (email: string, options: { role?: string }) => Promise<void>;
  const realFetch = globalThis.fetch;

  beforeEach(async () => {
    ({ authTestLogin } = await import('../../src/commands/auth.js'));
    written.length = 0;
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const answer = (location: string) => {
    globalThis.fetch = (async () =>
      new Response(null, {
        status: 302,
        headers: { location, 'set-cookie': 'refresh_token=refresh-1; Path=/api/auth; HttpOnly' },
      })) as typeof fetch;
  };

  const refuse = (body: string, status: number) => {
    globalThis.fetch = (async () => new Response(body, { status })) as typeof fetch;
  };

  it.each([
    ['the fragment', 'http://localhost:8319/auth/callback#token=access-1&expiresIn=600'],
    ['the query of an older API', 'http://localhost:8319/auth/callback?token=access-1&expiresIn=600'],
  ])('reads the access token from %s', async (_name, location) => {
    answer(location);

    await authTestLogin('lucia@example.com', { role: 'admin' });

    expect(saveTokens).toHaveBeenCalledWith({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      expiresAt: NOW + 600_000,
    });
    expect(written.join('\n')).not.toMatch(/access-1|refresh-1/);
  });

  it('saves nothing when the address has no token', async () => {
    answer('http://localhost:8319/auth/callback?error=authentication_failed');

    await expect(authTestLogin('lucia@example.com', {})).rejects.toThrow('No access token in redirect URL');
    expect(saveTokens).not.toHaveBeenCalled();
  });

  it('400: says which field does not validate (#876)', async () => {
    refuse(JSON.stringify({ code: 'BAD_REQUEST', message: 'Validation failed: email: Invalid email' }), 400);
    await expect(authTestLogin('juan', {})).rejects.toThrow('Validation failed: email: Invalid email');
  });

  it('an answer that is not JSON: says the status (#876)', async () => {
    refuse('<html></html>', 502);
    await expect(authTestLogin('juan@example.com', {})).rejects.toThrow('Unexpected response: 502');
  });
});
