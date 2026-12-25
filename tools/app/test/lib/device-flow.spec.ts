/**
 * Device sign-in polling (#783). `fetch`, the sleep and the token store are
 * mocked; time moves only when the flow sleeps.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';

const sleep = jest.fn<(ms: number) => Promise<void>>();
const saveTokens = jest.fn();

jest.unstable_mockModule('../../src/utils/exec.js', () => ({ sleep }));
jest.unstable_mockModule('../../src/lib/auth-store.js', () => ({ saveTokens }));
jest.unstable_mockModule('../../src/utils/config.js', () => ({ config: { apiUrl: 'http://api.test/api' } }));
jest.unstable_mockModule('../../src/utils/output.js', () => ({
  info: jest.fn(),
  blank: jest.fn(),
  bold: jest.fn(),
  dim: jest.fn(),
  warn: jest.fn(),
}));
jest.unstable_mockModule('open', () => ({ default: jest.fn(async () => undefined) }));

const { loginWithDeviceFlow, deviceTokenErrorCode, DeviceFlowError } = await import(
  '../../src/lib/device-flow.js'
);

const START = 1_800_000_000_000;
let now = START;
const fetchMock = jest.fn<typeof fetch>();

const json = (status: number, body: unknown) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

const codeAnswer = () =>
  json(200, {
    data: {
      deviceCode: 'dc',
      userCode: 'ABCD-1234',
      verificationUri: 'http://app.test/activate',
      verificationUriComplete: 'http://app.test/activate?code=ABCD-1234',
      expiresIn: 60,
      interval: 5,
    },
  });
const oauthError = (error: string) => json(400, { error, error_description: error });
const success = () =>
  json(200, { data: { accessToken: 'a', refreshToken: 'r', tokenType: 'Bearer', expiresIn: 900 } });

/** Answers the code request, then each poll in turn; the last one repeats. */
function answers(...polls: Array<() => Response>) {
  let i = 0;
  fetchMock.mockImplementation(async (url) => {
    if (String(url).endsWith('/auth/device/code')) return codeAnswer();
    return polls[Math.min(i++, polls.length - 1)]();
  });
}

const pollCount = () => fetchMock.mock.calls.length - 1;
const waits = () => sleep.mock.calls.map(([ms]) => ms);

beforeEach(() => {
  now = START;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
  jest.spyOn(global, 'fetch').mockImplementation(fetchMock);
  sleep.mockImplementation(async (ms) => {
    now += ms;
  });
});

describe('deviceTokenErrorCode', () => {
  it('reads the RFC 8628 top-level shape', () => {
    expect(deviceTokenErrorCode({ error: 'access_denied', error_description: 'x' })).toBe('access_denied');
  });

  it.each(['message', 'details', 'data'])('reads the older shape nested under %s', (key) => {
    expect(deviceTokenErrorCode({ code: 'BAD_REQUEST', [key]: { error: 'slow_down' } })).toBe('slow_down');
  });

  it.each([undefined, null, 'error', 42, {}, { message: 'Bad Request' }, { error: 7 }, { details: {} }])(
    'gives an empty string for %p',
    (body) => {
      expect(deviceTokenErrorCode(body)).toBe('');
    },
  );
});

describe('loginWithDeviceFlow', () => {
  it('saves and returns the tokens on success', async () => {
    answers(() => oauthError('authorization_pending'), success);

    const tokens = await loginWithDeviceFlow();

    expect(tokens).toEqual({ accessToken: 'a', refreshToken: 'r', expiresAt: now + 900_000 });
    expect(saveTokens).toHaveBeenCalledWith(tokens);
    expect(pollCount()).toBe(2);
  });

  it.each(['access_denied', 'expired_token', 'invalid_grant'])('stops at once on %s', async (code) => {
    answers(() => oauthError(code));

    const error: any = await loginWithDeviceFlow().catch((e) => e);

    expect(error).toBeInstanceOf(DeviceFlowError);
    expect(error.code).toBe(code);
    expect(pollCount()).toBe(1);
    expect(saveTokens).not.toHaveBeenCalled();
  });

  it('stops on the older nested shape too', async () => {
    answers(() => json(400, { code: 'BAD_REQUEST', details: { error: 'access_denied' } }));

    await expect(loginWithDeviceFlow()).rejects.toMatchObject({ code: 'access_denied' });
    expect(pollCount()).toBe(1);
  });

  it('waits 5 seconds longer after slow_down', async () => {
    answers(() => oauthError('slow_down'), () => oauthError('slow_down'), success);

    await loginWithDeviceFlow();

    expect(waits()).toEqual([5000, 10000, 15000]);
  });

  it.each<[string, () => Response]>([
    ['an unknown code', () => oauthError('something_new')],
    ['an unparseable body', () => json(502, '<html>Bad gateway</html>')],
    ['no error code', () => json(500, { message: 'boom' })],
    [
      'a network error',
      () => {
        throw new TypeError('fetch failed');
      },
    ],
  ])('keeps trying through %s only until the code expires', async (_name, answer) => {
    answers(answer);

    const error: any = await loginWithDeviceFlow().catch((e) => e);

    expect(error).toBeInstanceOf(DeviceFlowError);
    expect(error.code).toBe('timeout');
    expect(error.message).toContain('at the last attempt');
    expect(pollCount()).toBe(12);
    expect(now - START).toBe(60_000);
  });

  it('times out while still pending, without blaming the API', async () => {
    answers(() => oauthError('authorization_pending'));

    const error: any = await loginWithDeviceFlow().catch((e) => e);

    expect(error.code).toBe('timeout');
    expect(error.message).not.toContain('at the last attempt');
  });

  it.each<[string, () => Response]>([
    ['an empty object', () => json(200, {})],
    ['no refresh token', () => json(200, { data: { accessToken: 'a' } })],
    ['an unparseable body', () => json(200, 'ok')],
  ])('rejects a 200 without tokens: %s', async (_name, answer) => {
    answers(answer);

    await expect(loginWithDeviceFlow()).rejects.toMatchObject({ code: 'invalid_response' });
    expect(saveTokens).not.toHaveBeenCalled();
  });
});
