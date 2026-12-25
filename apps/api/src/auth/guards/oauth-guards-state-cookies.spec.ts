import { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleOAuthGuard } from './google-oauth.guard';
import { MicrosoftOAuthGuard } from './microsoft-oauth.guard';
import { oauthStateCookieResponseFor } from '../strategies/oauth-state-cookies';

describe.each([
  ['Google', GoogleOAuthGuard, '/api/auth/google'],
  ['Microsoft', MicrosoftOAuthGuard, '/api/auth/microsoft'],
] as const)('%s OAuth guard state cookies', (_name, Guard, path) => {
  function options(nodeEnv: string) {
    const headers: string[] = [];
    const raw = { headersSent: false, getHeader: () => undefined, setHeader: jest.fn() };
    const rawRequest = { headers: { cookie: 'a=1' } } as any;
    const reply = { raw, header: (_n: string, v: string) => headers.push(v) };
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ raw: rawRequest }), getResponse: () => reply }),
    } as unknown as ExecutionContext;
    const guard = new Guard({ get: () => nodeEnv } as unknown as ConfigService);
    return { result: guard.getAuthenticateOptions(context), rawRequest, headers };
  }

  it('hands Passport a cookie response and parses the request cookies', () => {
    const { result, rawRequest } = options('test');
    expect(result.response).toBe(oauthStateCookieResponseFor(rawRequest));
    expect(rawRequest.cookies).toEqual({ a: '1' });
  });

  it.each([
    ['production', true],
    ['development', false],
    ['test', false],
  ])('limits the cookie to its routes (nodeEnv %s, Secure %s)', (nodeEnv, secure) => {
    const { result, headers } = options(nodeEnv);
    result.response.cookie('n', '1');

    expect(headers[0]).toContain(`Path=${path};`);
    expect(headers[0]).toContain('HttpOnly; SameSite=Lax');
    expect(headers[0].endsWith('; Secure')).toBe(secure);
  });
});
