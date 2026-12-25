import type { IncomingMessage, ServerResponse } from 'http';
import {
  OAUTH_STATE_LIFETIME_SECONDS,
  deriveCookieKey,
  oauthStateCookieResponseFor,
  parseCookieHeader,
  prepareOAuthStateCookies,
} from './oauth-state-cookies';

function fakeRaw(initial?: string | string[], headersSent = false) {
  const headers: Record<string, unknown> = initial === undefined ? {} : { 'Set-Cookie': initial };
  return {
    headersSent,
    getHeader: jest.fn((name: string) => headers[name]),
    setHeader: jest.fn((name: string, value: unknown) => {
      headers[name] = value;
    }),
    headers,
  };
}

function prepare(options: { secure?: boolean; cookie?: string; raw?: ReturnType<typeof fakeRaw> } = {}) {
  const request = { headers: { cookie: options.cookie } } as unknown as IncomingMessage & {
    cookies?: Record<string, string>;
  };
  const raw = options.raw ?? fakeRaw();
  const reply = { header: jest.fn() };
  const response = prepareOAuthStateCookies(request, raw as unknown as ServerResponse, reply, {
    path: '/api/auth/x',
    secure: options.secure ?? false,
  });
  return { request, raw, reply, response };
}

describe('parseCookieHeader', () => {
  it.each([undefined, ''])('returns nothing for %p', (header) => {
    expect(parseCookieHeader(header)).toEqual({});
  });

  it('reads pairs, trimming spaces', () => {
    expect(parseCookieHeader(' a=1; b = 2 ')).toEqual({ a: '1', b: '2' });
  });

  it('keeps the first of duplicated names', () => {
    expect(parseCookieHeader('a=first; a=second')).toEqual({ a: 'first' });
  });

  it('keeps "=" inside a value', () => {
    expect(parseCookieHeader('t=ab==; u=x=y')).toEqual({ t: 'ab==', u: 'x=y' });
  });

  it('skips parts without a name', () => {
    expect(parseCookieHeader('flag; =v;  =w; a=1')).toEqual({ a: '1' });
  });

  it('keeps names that exist on Object.prototype', () => {
    expect(parseCookieHeader('constructor=1').constructor).toBe('1');
  });
});

describe('prepareOAuthStateCookies', () => {
  it('fills req.cookies from the header', () => {
    expect(prepare({ cookie: 'a=1' }).request.cookies).toEqual({ a: '1' });
  });

  it('does not replace cookies already parsed', () => {
    const request = { headers: { cookie: 'a=1' }, cookies: { b: '2' } } as any;
    prepareOAuthStateCookies(request, fakeRaw() as any, undefined, { path: '/p', secure: false });
    expect(request.cookies).toEqual({ b: '2' });
  });

  it('is found again by its request only', () => {
    const { request, response } = prepare();
    expect(oauthStateCookieResponseFor(request)).toBe(response);
    expect(oauthStateCookieResponseFor({})).toBeUndefined();
  });

  it.each([
    [false, 'name=v; Max-Age=600; Path=/api/auth/x; HttpOnly; SameSite=Lax'],
    [true, 'name=v; Max-Age=600; Path=/api/auth/x; HttpOnly; SameSite=Lax; Secure'],
  ])('writes the attributes with secure=%s to the raw response and the reply', (secure, expected) => {
    const { raw, reply, response } = prepare({ secure });
    response.cookie('name', 'v', { maxAge: 600_000 });

    expect(raw.headers['Set-Cookie']).toEqual([expected]);
    expect(reply.header).toHaveBeenCalledWith('Set-Cookie', expected);
  });

  it('turns maxAge milliseconds into Max-Age seconds, at least 1', () => {
    const { raw, response } = prepare();
    response.cookie('a', 'v', { maxAge: 90_999 });
    response.cookie('b', 'v', { maxAge: 10 });
    response.cookie('c', 'v');

    const written = raw.headers['Set-Cookie'] as string[];
    expect(written[0]).toContain('Max-Age=90;');
    expect(written[1]).toContain('Max-Age=1;');
    expect(written[2]).toContain(`Max-Age=${OAUTH_STATE_LIFETIME_SECONDS};`);
  });

  it('encodes the value so it cannot add attributes', () => {
    const { raw, response } = prepare();
    response.cookie('a', 'x; Domain=evil', { maxAge: 1000 });
    expect((raw.headers['Set-Cookie'] as string[])[0].startsWith('a=x%3B%20Domain%3Devil;')).toBe(true);
  });

  it('clears a cookie with the same path and flags', () => {
    const { raw, reply, response } = prepare({ secure: true });
    response.clearCookie('name');

    const expected =
      'name=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/api/auth/x; HttpOnly; SameSite=Lax; Secure';
    expect(raw.headers['Set-Cookie']).toEqual([expected]);
    expect(reply.header).toHaveBeenCalledWith('Set-Cookie', expected);
  });

  it('keeps Set-Cookie headers already on the raw response', () => {
    const { raw, response } = prepare({ raw: fakeRaw('other=1') });
    response.cookie('a', 'v', { maxAge: 1000 });
    expect(raw.headers['Set-Cookie']).toHaveLength(2);
    expect((raw.headers['Set-Cookie'] as string[])[0]).toBe('other=1');
  });

  it('writes nothing to a raw response whose headers are sent', () => {
    const { raw, response } = prepare({ raw: fakeRaw(undefined, true) });
    response.cookie('a', 'v');
    response.clearCookie('a');
    expect(raw.setHeader).not.toHaveBeenCalled();
  });

  it.each(['', 'a b', 'a;b', 'a=b', 'a\r\nSet-Cookie: x', 'n'.repeat(1025)])(
    'refuses the cookie name %p',
    (name) => {
      const { raw, reply, response } = prepare();
      expect(() => response.cookie(name, 'v')).toThrow('Invalid state cookie name');
      expect(() => response.clearCookie(name)).toThrow('Invalid state cookie name');
      expect(raw.setHeader).not.toHaveBeenCalled();
      expect(reply.header).not.toHaveBeenCalled();
    },
  );
});

describe('deriveCookieKey', () => {
  it('is deterministic', () => {
    expect(deriveCookieKey('secret', 'purpose', 32)).toBe(deriveCookieKey('secret', 'purpose', 32));
  });

  it('differs by purpose and by secret', () => {
    const key = deriveCookieKey('secret', 'purpose', 32);
    expect(deriveCookieKey('secret', 'other', 32)).not.toBe(key);
    expect(deriveCookieKey('other', 'purpose', 32)).not.toBe(key);
  });

  it.each([1, 12, 31, 32, 64])('has the asked length (%i), all printable', (length) => {
    const key = deriveCookieKey('secret', 'purpose', length);
    expect(key).toHaveLength(length);
    expect(key).toMatch(/^[A-Za-z0-9+/=]+$/);
    expect(Buffer.byteLength(key)).toBe(length);
  });

  it('refuses an empty secret', () => {
    expect(() => deriveCookieKey('', 'purpose', 32)).toThrow(/secret is required/);
  });
});
