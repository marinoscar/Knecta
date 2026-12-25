/**
 * Single sign-on round trip with the REAL guards and strategies (issue #783).
 *
 * The other OAuth specs replace the strategies, so they cannot see the `state`,
 * the `nonce` or the claim checks. Here only the provider is stubbed: Google's
 * token exchange and profile call, Microsoft's metadata and token endpoint. The
 * Microsoft ID token is signed with a key generated here and validated by the
 * library. The login handlers are spied on: a refused callback must never
 * reach them.
 */
import { generateKeyPairSync } from 'crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AuthService } from '../../src/auth/auth.service';
import { closeTestApp, createTestApp, TestContext } from '../helpers/test-app.helper';

// Same library instances as the ones the application loads.
const jws = require('jws');
const { Metadata } = require('passport-azure-ad/lib/metadata');
const { OIDCStrategy } = require('passport-azure-ad');

const APP_URL = 'http://localhost:3000';
const CLIENT_ID = 'ms-test-client-id';
const TID = '11111111-1111-4111-8111-111111111111';
const OTHER_TID = '22222222-2222-4222-8222-222222222222';
/** What a refused callback answers today: the guard's plain Error, not a 401. */
const REFUSED_STATUS = 500;

const TOKENS = { accessToken: 'access-token', refreshToken: 'refresh-token', expiresIn: 900 };

const issuer = (tid: string) => `https://login.microsoftonline.com/${tid}/v2.0`;

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = publicKey.export({ format: 'jwk' }) as { n: string; e: string };
const privatePem = privateKey.export({ type: 'pkcs1', format: 'pem' }) as string;

/** Claims of the next ID token the stubbed token endpoint returns. */
let nextClaims: Record<string, unknown> = {};

type Response = Awaited<ReturnType<NestFastifyApplication['inject']>>;

const setCookies = (response: Response): string[] =>
  ([] as string[]).concat((response.headers['set-cookie'] as string | string[] | undefined) ?? []);

/** The cookies one browser holds; `Max-Age=0` removes, as a browser does. */
class Browser {
  private readonly jar = new Map<string, string>();

  constructor(private readonly app: NestFastifyApplication) {}

  async get(url: string): Promise<Response> {
    const cookie = this.header();
    const response = await this.app.inject({
      method: 'GET',
      url,
      headers: cookie ? { cookie } : {},
    });
    for (const line of setCookies(response)) {
      const pair = line.split(';')[0];
      const name = pair.slice(0, pair.indexOf('='));
      if (/;\s*Max-Age=0(;|$)/i.test(line)) this.jar.delete(name);
      else this.jar.set(name, pair.slice(name.length + 1));
    }
    return response;
  }

  header(): string {
    return [...this.jar].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  names(): string[] {
    return [...this.jar.keys()];
  }
}

async function startSignIn(app: NestFastifyApplication, provider: 'google' | 'microsoft') {
  const browser = new Browser(app);
  const response = await browser.get(`/api/auth/${provider}`);
  expect(response.statusCode).toBe(302);
  const location = new URL(response.headers.location as string);
  return {
    browser,
    response,
    location,
    state: location.searchParams.get('state')!,
    nonce: location.searchParams.get('nonce')!,
  };
}

const callbackUrl = (provider: string, query: Record<string, string>) =>
  `/api/auth/${provider}/callback?${new URLSearchParams(query)}`;

function expectRefused(response: Response, login: jest.SpyInstance) {
  // The point: nobody is signed in.
  expect(login).not.toHaveBeenCalled();
  expect(setCookies(response).join('\n')).not.toContain('refresh_token=');
  expect(String(response.headers.location ?? '')).not.toContain('token=');
  // The shape it takes today.
  expect(response.statusCode).toBe(REFUSED_STATUS);
}

function expectSignedIn(response: Response) {
  expect(response.statusCode).toBe(302);
  const location = new URL(response.headers.location as string);
  expect(location.origin + location.pathname).toBe(`${APP_URL}/auth/callback`);
  expect(location.searchParams.get('token')).toBe(TOKENS.accessToken);
  expect(setCookies(response).join('\n')).toContain(`refresh_token=${TOKENS.refreshToken};`);
}

const ENV_KEYS = [
  'APP_URL',
  'MICROSOFT_CLIENT_ID',
  'MICROSOFT_CLIENT_SECRET',
  'MICROSOFT_CALLBACK_URL',
  'MICROSOFT_TENANT_ID',
] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

async function appForTenant(tenant: string): Promise<TestContext> {
  process.env.APP_URL = APP_URL;
  process.env.MICROSOFT_CLIENT_ID = CLIENT_ID;
  process.env.MICROSOFT_CLIENT_SECRET = 'ms-test-client-secret';
  process.env.MICROSOFT_CALLBACK_URL = `${APP_URL}/api/auth/microsoft/callback`;
  process.env.MICROSOFT_TENANT_ID = tenant;
  return createTestApp();
}

beforeAll(() => {
  jest.spyOn(Metadata.prototype, 'fetch').mockImplementation(function (this: any, ...args: any[]) {
    const tenant = /microsoftonline\.com\/([^/]+)\//.exec(this.url)![1];
    this.oidc = {
      algorithms: ['RS256'],
      authorization_endpoint: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
      token_endpoint: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
      // The multi-tenant endpoints publish a template, not an issuer.
      issuer: issuer(tenant === 'common' ? '{tenantid}' : tenant),
      keys: [{ kid: 'k1', n: jwk.n, e: jwk.e, kty: 'RSA' }],
    };
    args[0]();
  });

  jest
    .spyOn(OIDCStrategy.prototype, '_getAccessTokenBySecretOrAssertion')
    .mockImplementation((...args: any[]) => {
      const now = Math.floor(Date.now() / 1000);
      const payload = {
        aud: CLIENT_ID,
        iat: now,
        nbf: now - 5,
        exp: now + 300,
        sub: 'subject',
        ...nextClaims,
      };
      const idToken = jws.sign({
        header: { alg: 'RS256', kid: 'k1', typ: 'JWT' },
        payload,
        privateKey: privatePem,
      });
      args[3](null, { id_token: idToken, access_token: 'ms-access', token_type: 'Bearer' });
    });
});

afterAll(() => {
  jest.restoreAllMocks();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe('Google sign-in state (real guard and strategy)', () => {
  let context: TestContext;
  let app: NestFastifyApplication;
  let login: jest.SpyInstance;
  let exchange: jest.Mock;

  beforeAll(async () => {
    context = await appForTenant('common');
    app = context.app;

    const strategy = context.module.get<any>('GOOGLE_STRATEGY', { strict: false });
    exchange = jest.fn((_code: string, _params: unknown, done: Function) =>
      done(null, 'google-access', 'google-refresh', {}),
    );
    strategy._oauth2.getOAuthAccessToken = exchange;
    strategy.userProfile = (_token: string, done: Function) =>
      done(null, {
        id: 'google-1',
        displayName: 'Lucía Gómez',
        emails: [{ value: 'lucia@example.com' }],
      });
    login = jest.spyOn(context.module.get(AuthService, { strict: false }), 'handleGoogleLogin');
  });

  beforeEach(() => {
    login.mockReset().mockResolvedValue(TOKENS);
    exchange.mockClear();
  });

  afterAll(async () => {
    login.mockRestore();
    await closeTestApp(context);
  });

  const callback = (state: string) => callbackUrl('google', { code: 'c', state });

  it('starts with a state and keeps it in an HttpOnly cookie', async () => {
    const { response, state, location } = await startSignIn(app, 'google');

    expect(location.hostname).toBe('accounts.google.com');
    expect(state).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(setCookies(response)).toEqual([
      `knecta-oauth-state.google.${state}=1; Max-Age=600; Path=/api/auth/google; HttpOnly; SameSite=Lax`,
    ]);
  });

  it('signs in on a matching callback, clears the state cookie and sets refresh_token', async () => {
    const { browser, state } = await startSignIn(app, 'google');
    const response = await browser.get(callback(state));

    expectSignedIn(response);
    expect(login).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'google-1', email: 'lucia@example.com' }),
    );
    expect(setCookies(response).join('\n')).toContain(
      `knecta-oauth-state.google.${state}=; Max-Age=0;`,
    );
    expect(browser.names()).toEqual(['refresh_token']);
  });

  it('refuses a second callback from the same browser', async () => {
    const { browser, state } = await startSignIn(app, 'google');
    expectSignedIn(await browser.get(callback(state)));
    login.mockClear();

    const again = await browser.get(callback(state));

    expectRefused(again, login);
  });

  it('refuses a callback in a browser without the state cookie', async () => {
    const { state } = await startSignIn(app, 'google');
    const response = await new Browser(app).get(callback(state));

    expectRefused(response, login);
    expect(exchange).not.toHaveBeenCalled();
  });

  it('refuses a state that belongs to another browser', async () => {
    const victim = await startSignIn(app, 'google');
    const attacker = await startSignIn(app, 'google');

    const response = await victim.browser.get(callback(attacker.state));

    expectRefused(response, login);
    expect(exchange).not.toHaveBeenCalled();
  });

  it.each([
    ['without state', { code: 'c' }],
    ['with an empty state', { code: 'c', state: '' }],
    ['with a wrong state', { code: 'c', state: 'B'.repeat(32) }],
    ['with a malformed state', { code: 'c', state: 'nope' }],
  ])('refuses a callback %s', async (_label, query) => {
    const { browser } = await startSignIn(app, 'google');
    const response = await browser.get(callbackUrl('google', query as Record<string, string>));

    expectRefused(response, login);
    expect(exchange).not.toHaveBeenCalled();
  });

  it('refuses a provider error answer', async () => {
    const { browser, state } = await startSignIn(app, 'google');
    const response = await browser.get(callbackUrl('google', { error: 'access_denied', state }));

    expectRefused(response, login);
  });
});

describe.each([
  ['common', 'common'],
  ['a specific tenant', TID],
])('Microsoft sign-in state and claims (real guard and strategy, %s)', (_label, tenant) => {
  const multiTenant = tenant === 'common';
  let context: TestContext;
  let app: NestFastifyApplication;
  let login: jest.SpyInstance;

  beforeAll(async () => {
    context = await appForTenant(tenant);
    app = context.app;
    login = jest.spyOn(context.module.get(AuthService, { strict: false }), 'handleMicrosoftLogin');
  });

  beforeEach(() => {
    login.mockReset().mockResolvedValue(TOKENS);
  });

  afterAll(async () => {
    login.mockRestore();
    await closeTestApp(context);
  });

  const claims = (nonce: string, extra: Record<string, unknown> = {}) => ({
    nonce,
    tid: TID,
    oid: 'object-1',
    iss: issuer(TID),
    name: 'Diego Ramírez',
    email: 'diego@corp.example',
    xms_edov: true,
    ...extra,
  });

  const callback = (state: string) => callbackUrl('microsoft', { code: 'c', state });

  /** A browser that started a sign-in, with the token the provider will answer. */
  async function answering(extra: Record<string, unknown> = {}) {
    const started = await startSignIn(app, 'microsoft');
    nextClaims = claims(started.nonce, extra);
    return started;
  }

  it('starts with a state and a nonce kept in an encrypted HttpOnly cookie', async () => {
    const { response, state, nonce, location } = await startSignIn(app, 'microsoft');

    expect(location.hostname).toBe('login.microsoftonline.com');
    expect(location.searchParams.get('response_type')).toBe('code');
    expect(state).toBeTruthy();
    expect(nonce).toBeTruthy();

    const cookies = setCookies(response);
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(
      /^passport-aad\.\d+\.[0-9a-f]+\.[0-9a-f]+=0; Max-Age=600; Path=\/api\/auth\/microsoft; HttpOnly; SameSite=Lax$/,
    );
    expect(cookies[0]).not.toContain(state);
    expect(cookies[0]).not.toContain(nonce);
  });

  it('signs in on a matching callback, clears the state cookie and sets refresh_token', async () => {
    const { browser, state } = await answering();
    const [stateCookie] = browser.names();

    const response = await browser.get(callback(state));

    expectSignedIn(response);
    expect(login).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'object-1', email: 'diego@corp.example' }),
    );
    expect(setCookies(response).join('\n')).toContain(`${stateCookie}=; Max-Age=0;`);
    expect(browser.names()).toEqual(['refresh_token']);
  });

  it('refuses a second callback from the same browser', async () => {
    const { browser, state } = await answering();
    expectSignedIn(await browser.get(callback(state)));
    login.mockClear();

    expectRefused(await browser.get(callback(state)), login);
  });

  it('refuses a callback in a browser without the state cookie', async () => {
    const { state } = await answering();

    expectRefused(await new Browser(app).get(callback(state)), login);
  });

  it('refuses a state that belongs to another browser', async () => {
    const victim = await startSignIn(app, 'microsoft');
    const attacker = await answering();

    expectRefused(await victim.browser.get(callback(attacker.state)), login);
  });

  it.each([
    ['without state', { code: 'c' }],
    ['with a wrong state', { code: 'c', state: 'B'.repeat(32) }],
  ])('refuses a callback %s', async (_name, query) => {
    const { browser } = await answering();

    const response = await browser.get(callbackUrl('microsoft', query as Record<string, string>));

    expectRefused(response, login);
  });

  it.each<[string, Record<string, unknown>]>([
    ['the nonce is not the one of the request', { nonce: 'another-nonce' }],
    ['there is no nonce', { nonce: undefined }],
    ['the audience is another application', { aud: 'other-client' }],
    ['the token has expired', { exp: 1, iat: 1, nbf: 1 }],
    ['the issuer is another tenant than tid', { iss: issuer(OTHER_TID) }],
    ['the issuer is foreign', { iss: 'https://evil.example/v2.0' }],
    ['there is no object id', { oid: undefined }],
  ])('refuses a token when %s', async (_name, extra) => {
    const { browser, state } = await answering(extra);

    expectRefused(await browser.get(callback(state)), login);
  });

  it('refuses a token of another tenant, issuer and tid alike', async () => {
    const { browser, state } = await answering({ tid: OTHER_TID, iss: issuer(OTHER_TID) });
    const response = await browser.get(callback(state));

    if (multiTenant) expectSignedIn(response);
    else expectRefused(response, login);
  });

  it.each<[string, Record<string, unknown>]>([
    [
      'an email without xms_edov',
      { xms_edov: undefined, email: 'admin@victim.example' },
    ],
    ['xms_edov false', { xms_edov: false }],
    [
      'only preferred_username',
      { xms_edov: undefined, email: undefined, preferred_username: 'admin@victim.example' },
    ],
  ])(`${multiTenant ? 'refuses' : 'accepts'} %s`, async (_name, extra) => {
    const { browser, state } = await answering(extra);
    const response = await browser.get(callback(state));

    if (multiTenant) {
      expectRefused(response, login);
      expect(response.body).not.toContain('victim.example');
    } else {
      expectSignedIn(response);
    }
  });
});
