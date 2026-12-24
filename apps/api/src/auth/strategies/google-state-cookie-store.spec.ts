import type { ServerResponse } from 'http';
import { GOOGLE_STATE_COOKIE_PATH, GoogleStateCookieStore } from './google.strategy';
import { prepareOAuthStateCookies } from './oauth-state-cookies';

const PREFIX = 'knecta-oauth-state.google.';
const STATE = 'A'.repeat(32);

/** A request prepared as the guard does, and the Set-Cookie headers written for it. */
function prepared(cookie?: string) {
  const written: string[] = [];
  const request = { headers: { cookie } } as any;
  const raw = { headersSent: false, getHeader: () => undefined, setHeader: () => undefined };
  prepareOAuthStateCookies(
    request,
    raw as unknown as ServerResponse,
    { header: (_name: string, value: string) => written.push(value) },
    { path: GOOGLE_STATE_COOKIE_PATH, secure: false },
  );
  return { request, written };
}

describe('GoogleStateCookieStore', () => {
  const store = new GoogleStateCookieStore();

  describe('store', () => {
    it('sets one cookie and returns a 32-character state', () => {
      const { request, written } = prepared();
      const callback = jest.fn();
      store.store(request, callback);

      const [error, state] = callback.mock.calls[0];
      expect(error).toBeNull();
      expect(state).toMatch(/^[A-Za-z0-9_-]{32}$/);
      expect(written).toEqual([
        `${PREFIX}${state}=1; Max-Age=600; Path=/api/auth/google; HttpOnly; SameSite=Lax`,
      ]);
    });

    it('returns a new state each time', () => {
      const { request } = prepared();
      const callback = jest.fn();
      store.store(request, callback);
      store.store(request, callback);
      expect(callback.mock.calls[0][1]).not.toBe(callback.mock.calls[1][1]);
    });

    it('fails when no response was prepared for the request', () => {
      const callback = jest.fn();
      store.store({}, callback);
      expect(callback.mock.calls[0][0]).toBeInstanceOf(Error);
      expect(callback.mock.calls[0][1]).toBeUndefined();
    });
  });

  describe('verify', () => {
    it('accepts the state of a cookie the browser holds, and clears it', () => {
      const { request, written } = prepared(`${PREFIX}${STATE}=1`);
      const callback = jest.fn();
      store.verify(request, STATE, callback);

      expect(callback).toHaveBeenCalledWith(null, true);
      expect(written).toHaveLength(1);
      expect(written[0]).toContain(`${PREFIX}${STATE}=; Max-Age=0;`);
    });

    it.each<[string, string | undefined, unknown]>([
      ['there is no cookie', undefined, STATE],
      ['the state is another one', `${PREFIX}${STATE}=1`, 'B'.repeat(32)],
      ['the cookie value is not 1', `${PREFIX}${STATE}=0`, STATE],
      ['the state is too short', `${PREFIX}abc=1`, 'abc'],
      ['the state is too long', `${PREFIX}${STATE}A=1`, `${STATE}A`],
      ['the state has other characters', undefined, `${'A'.repeat(31)};`],
      ['the state is missing', `${PREFIX}${STATE}=1`, undefined],
      ['the state is an array', `${PREFIX}${STATE}=1`, [STATE]],
      ['the state is an object', `${PREFIX}${STATE}=1`, { toString: () => STATE }],
    ])('refuses when %s', (_label, cookie, state) => {
      const { request, written } = prepared(cookie);
      const callback = jest.fn();
      store.verify(request, state as string, callback);

      expect(callback).toHaveBeenCalledWith(null, false, {
        message: 'Invalid authorization request state.',
      });
      expect(written).toEqual([]);
    });

    it('refuses a request with no cookies at all', () => {
      const callback = jest.fn();
      store.verify({}, STATE, callback);
      expect(callback.mock.calls[0][1]).toBe(false);
    });
  });
});
