/**
 * Single sign-on round trip with the REAL guards and strategies (issue #783).
 *
 * The other OAuth specs replace the strategies, so they cannot see the `state`,
 * the `nonce` or the claim checks. Here only the provider is stubbed: Google's
 * token exchange and profile call, Microsoft's metadata and token endpoint. The
 * Microsoft ID token is signed with a key generated here and validated by the
 * library. The login handlers are spied on: a refused callback must never
 * reach them, and sends the browser back to the web app with a fixed code (#877).
 * A successful one hands over the access token in the fragment, and nothing of
 * the sign-in reaches a log (#880).
 */
import { generateKeyPairSync } from 'crypto';
import { inspect } from 'util';
import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AuthService } from '../../src/auth/auth.service';
import { closeTestApp, createTestApp, TestContext } from '../helpers/test-app.helper';
import { clearMockUserRegistry, setupBaseMocks, setupMockUser } from '../fixtures/mock-setup.helper';
import { resetPrismaMock } from '../mocks/prisma.mock';

// Same library instances as the ones the application loads.
const jws = require('jws');
const { Metadata } = require('passport-azure-ad/lib/metadata');
const { OIDCStrategy } = require('passport-azure-ad');

const APP_URL = 'http://localhost:3000';
const CLIENT_ID = 'ms-test-client-id';
const TID = '11111111-1111-4111-8111-111111111111';
const OTHER_TID = '22222222-2222-4222-8222-222222222222';
/** Sent as the authorization code of every callback: never in an address or a log. */
const CODE = 'authorization-code-7391';
/** Text only the provider wrote: never in an address or a log. */
const PROVIDER_TEXT = 'text-of-the-provider';

type RefusalCode = 'sign_in_cancelled' | 'sign_in_expired' | 'authentication_failed';

const TOKENS = { accessToken: 'access-token', refreshToken: 'refresh-token', expiresIn: 900 };

const issuer = (tid: string) => `https://login.microsoftonline.com/${tid}/v2.0`;

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = publicKey.export({ format: 'jwk' }) as { n: string; e: string };
const privatePem = privateKey.export({ type: 'pkcs1', format: 'pem' }) as string;

/** Claims of the next ID token the stubbed token endpoint returns. */
let nextClaims: Record<string, unknown> = {};
/** When set, Microsoft's token endpoint answers this error instead. */
let tokenError: unknown;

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

/** Everything the API logged since the start of the test, errors with their stacks. */
let logged: string[] = [];
const logText = () => logged.join('\n');

function expectRefused(
  response: Response,
  login: jest.SpyInstance,
  provider: 'google' | 'microsoft',
  code: RefusalCode,
  secrets: string[] = [],
) {
  // The point: nobody is signed in.
  expect(login).not.toHaveBeenCalled();
  expect(setCookies(response).join('\n')).not.toContain('refresh_token=');
  // The whole address: no token and nothing of the provider or the query.
  expect(response.statusCode).toBe(302);
  expect(response.headers.location).toBe(`${APP_URL}/auth/callback?error=${code}`);
  expect(response.body).toBe('');

  const lines = logged.filter((line) => line.includes('Single sign-on refused'));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/^warn /);
  expect(lines[0]).toContain(`provider=${provider} code=${code}`);
  for (const secret of [CODE, PROVIDER_TEXT, ...secrets]) {
    expect(logText()).not.toContain(secret);
  }
}

function expectSignedIn(response: Response) {
  expect(response.statusCode).toBe(302);
  const location = new URL(response.headers.location as string);
  expect(location.origin + location.pathname).toBe(`${APP_URL}/auth/callback`);
  expect(location.search).toBe('');
  expect(Object.fromEntries(new URLSearchParams(location.hash.slice(1)))).toEqual({
    token: TOKENS.accessToken,
    expiresIn: '900',
  });
  expect(setCookies(response).join('\n')).toContain(`refresh_token=${TOKENS.refreshToken};`);
}

/** The database holds one active user, whom every sign-in of the test finds. */
function knownUser(context: TestContext, email: string): void {
  resetPrismaMock();
  clearMockUserRegistry();
  setupBaseMocks();
  setupMockUser({ email });
  context.prismaMock.allowedEmail.findUnique.mockResolvedValue({ id: 'allowed-1', email });
  context.prismaMock.userIdentity.findUnique.mockResolvedValue(null);
  context.prismaMock.userIdentity.create.mockResolvedValue({});
  context.prismaMock.refreshToken.create.mockResolvedValue({});
}

/** A sign-in with real tokens: they are in the fragment and the cookie, and in no log (#880). */
function expectNothingLogged(response: Response, completed: string, secrets: string[]) {
  expect(response.statusCode).toBe(302);
  const location = new URL(response.headers.location as string);
  expect(location.origin + location.pathname).toBe(`${APP_URL}/auth/callback`);
  expect(location.search).toBe('');
  const fragment = new URLSearchParams(location.hash.slice(1));
  expect([...fragment.keys()]).toEqual(['token', 'expiresIn']);
  const accessToken = fragment.get('token')!;
  expect(accessToken).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
  expect(Number(fragment.get('expiresIn'))).toBeGreaterThan(0);
  const refreshToken = /refresh_token=([^;]+);/.exec(setCookies(response).join('\n'))![1];
  expect(refreshToken.length).toBeGreaterThan(20);

  // The capture works: the request log and the line that says it completed.
  expect(logText()).toContain('incoming request');
  expect(logged.filter((line) => line.includes(completed))).toEqual([`log ${completed}`]);
  for (const secret of [accessToken, refreshToken, decodeURIComponent(refreshToken), ...secrets]) {
    expect(logText()).not.toContain(secret);
  }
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
  return createTestApp({ requestLog: (line) => logged.push(line) });
}

beforeEach(() => {
  logged = [];
});

beforeAll(() => {
  for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
      logged.push(`${level} ${args.map((arg) => (typeof arg === 'string' ? arg : inspect(arg))).join(' ')}`);
    });
  }
  // The libraries write to the process streams themselves.
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream) as (...args: unknown[]) => boolean;
    jest.spyOn(stream, 'write').mockImplementation(((...args: unknown[]) => {
      logged.push(String(args[0]));
      return write(...args);
    }) as typeof stream.write);
  }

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
      if (tokenError) return args[3](tokenError);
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
  let realGoogleLogin: AuthService['handleGoogleLogin'];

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
    const service = context.module.get(AuthService, { strict: false });
    realGoogleLogin = service.handleGoogleLogin.bind(service);
    login = jest.spyOn(service, 'handleGoogleLogin');
  });

  beforeEach(() => {
    login.mockReset().mockResolvedValue(TOKENS);
    exchange.mockClear();
  });

  afterAll(async () => {
    login.mockRestore();
    await closeTestApp(context);
  });

  const callback = (state: string) => callbackUrl('google', { code: CODE, state });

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

  it('hands over real tokens without logging any part of the sign-in', async () => {
    knownUser(context, 'lucia@example.com');
    login.mockImplementation(realGoogleLogin);
    const { browser, state } = await startSignIn(app, 'google');

    const response = await browser.get(callback(state));

    expectNothingLogged(response, 'Single sign-on completed: provider=google', [CODE, state]);
  });

  it('refuses a second callback from the same browser', async () => {
    const { browser, state } = await startSignIn(app, 'google');
    expectSignedIn(await browser.get(callback(state)));
    login.mockClear();

    const again = await browser.get(callback(state));

    expectRefused(again, login, 'google', 'sign_in_expired', [state]);
  });

  it('refuses a callback in a browser without the state cookie', async () => {
    const { state } = await startSignIn(app, 'google');
    const response = await new Browser(app).get(callback(state));

    expectRefused(response, login, 'google', 'sign_in_expired', [state]);
    expect(exchange).not.toHaveBeenCalled();
  });

  it('refuses a state that belongs to another browser', async () => {
    const victim = await startSignIn(app, 'google');
    const attacker = await startSignIn(app, 'google');

    const response = await victim.browser.get(callback(attacker.state));

    expectRefused(response, login, 'google', 'sign_in_expired', [attacker.state, victim.state]);
    expect(exchange).not.toHaveBeenCalled();
  });

  it.each([
    ['without state', { code: CODE }],
    ['with an empty state', { code: CODE, state: '' }],
    ['with a wrong state', { code: CODE, state: 'B'.repeat(32) }],
    ['with a malformed state', { code: CODE, state: 'nope' }],
  ])('refuses a callback %s', async (_label, query) => {
    const { browser } = await startSignIn(app, 'google');
    const response = await browser.get(callbackUrl('google', query as Record<string, string>));

    expectRefused(response, login, 'google', 'sign_in_expired', query.state ? [query.state] : []);
    expect(exchange).not.toHaveBeenCalled();
  });

  it.each<[string, RefusalCode]>([
    ['access_denied', 'sign_in_cancelled'],
    ['temporarily_unavailable', 'authentication_failed'],
    ['access_denied_text-of-the-provider', 'authentication_failed'],
  ])('refuses the provider error %s as %s', async (error, code) => {
    const { browser, state } = await startSignIn(app, 'google');
    const response = await browser.get(
      callbackUrl('google', { error, error_description: PROVIDER_TEXT, state }),
    );

    expectRefused(response, login, 'google', code, [state]);
    expect(exchange).not.toHaveBeenCalled();
  });

  it('reports a provider error by its code even without the state cookie', async () => {
    // passport-oauth2 reads `error` before the state: nobody is signed in either way.
    const response = await new Browser(app).get(
      callbackUrl('google', { error: 'access_denied', error_description: PROVIDER_TEXT }),
    );

    expectRefused(response, login, 'google', 'sign_in_cancelled');
  });

  it('refuses when the code exchange fails, and clears the state cookie', async () => {
    exchange.mockImplementationOnce((_code: string, _params: unknown, done: Function) =>
      done({
        statusCode: 400,
        data: JSON.stringify({ error: 'invalid_grant', error_description: PROVIDER_TEXT }),
      }),
    );
    const { browser, state } = await startSignIn(app, 'google');
    const response = await browser.get(callback(state));

    expect(exchange).toHaveBeenCalledTimes(1);
    expectRefused(response, login, 'google', 'authentication_failed', [state]);
    expect(setCookies(response)).toHaveLength(1);
    expect(setCookies(response)[0]).toContain(`knecta-oauth-state.google.${state}=; Max-Age=0;`);
    expect(browser.names()).toEqual([]);
  });

  it('refuses a profile without an email', async () => {
    const strategy = context.module.get<any>('GOOGLE_STRATEGY', { strict: false });
    const userProfile = strategy.userProfile;
    strategy.userProfile = (_token: string, done: Function) => done(null, { id: 'google-1' });
    try {
      const { browser, state } = await startSignIn(app, 'google');
      expectRefused(await browser.get(callback(state)), login, 'google', 'authentication_failed', [state]);
    } finally {
      strategy.userProfile = userProfile;
    }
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
  let realMicrosoftLogin: AuthService['handleMicrosoftLogin'];

  beforeAll(async () => {
    context = await appForTenant(tenant);
    app = context.app;
    const service = context.module.get(AuthService, { strict: false });
    realMicrosoftLogin = service.handleMicrosoftLogin.bind(service);
    login = jest.spyOn(service, 'handleMicrosoftLogin');
  });

  beforeEach(() => {
    login.mockReset().mockResolvedValue(TOKENS);
    tokenError = undefined;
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

  const callback = (state: string) => callbackUrl('microsoft', { code: CODE, state });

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

  it('hands over real tokens without logging any part of the sign-in', async () => {
    knownUser(context, 'diego@corp.example');
    login.mockImplementation(realMicrosoftLogin);
    const { browser, state } = await answering();

    const response = await browser.get(callback(state));

    expectNothingLogged(response, 'Single sign-on completed: provider=microsoft', [CODE, state]);
  });

  it('refuses a second callback from the same browser', async () => {
    const { browser, state } = await answering();
    expectSignedIn(await browser.get(callback(state)));
    login.mockClear();

    expectRefused(await browser.get(callback(state)), login, 'microsoft', 'sign_in_expired', [state]);
  });

  it('refuses a callback in a browser without the state cookie', async () => {
    const { state } = await answering();

    expectRefused(await new Browser(app).get(callback(state)), login, 'microsoft', 'sign_in_expired', [state]);
  });

  it('refuses a state that belongs to another browser', async () => {
    const victim = await startSignIn(app, 'microsoft');
    const attacker = await answering();

    expectRefused(await victim.browser.get(callback(attacker.state)), login, 'microsoft', 'sign_in_expired', [
      attacker.state,
      victim.state,
    ]);
  });

  it.each([
    ['without state', { code: CODE }],
    ['with a wrong state', { code: CODE, state: 'B'.repeat(32) }],
    ['that says cancelled, without state', { error: 'access_denied' }],
    ['that says cancelled, with a wrong state', { error: 'access_denied', state: 'B'.repeat(32) }],
  ])('refuses a callback %s', async (_name, query) => {
    const { browser } = await answering();

    const response = await browser.get(callbackUrl('microsoft', query as Record<string, string>));

    expectRefused(response, login, 'microsoft', 'sign_in_expired', query.state ? [query.state] : []);
  });

  it('refuses a malformed state that makes the library throw', async () => {
    const response = await new Browser(app).get(
      `/api/auth/microsoft/callback?code=${CODE}${'&state=x'.repeat(40)}`,
    );

    expectRefused(response, login, 'microsoft', 'sign_in_expired');
  });

  it.each<[string, RefusalCode]>([
    ['access_denied', 'sign_in_cancelled'],
    ['server_error', 'authentication_failed'],
  ])('refuses the provider error %s as %s, and clears the state cookie', async (error, code) => {
    const { browser, state } = await startSignIn(app, 'microsoft');
    const response = await browser.get(
      callbackUrl('microsoft', { error, error_description: PROVIDER_TEXT, state }),
    );

    expectRefused(response, login, 'microsoft', code, [state]);
    expect(setCookies(response)).toHaveLength(1);
    expect(browser.names()).toEqual([]);
  });

  it('refuses when the code exchange fails, and clears the state cookie', async () => {
    const { browser, state } = await answering();
    tokenError = { statusCode: 400, data: JSON.stringify({ error_description: PROVIDER_TEXT }) };
    const response = await browser.get(callback(state));

    expectRefused(response, login, 'microsoft', 'authentication_failed', [state]);
    expect(setCookies(response)).toHaveLength(1);
    expect(browser.names()).toEqual([]);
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

    expectRefused(await browser.get(callback(state)), login, 'microsoft', 'authentication_failed', [state]);
  });

  it('refuses a token of another tenant, issuer and tid alike', async () => {
    const { browser, state } = await answering({ tid: OTHER_TID, iss: issuer(OTHER_TID) });
    const response = await browser.get(callback(state));

    if (multiTenant) expectSignedIn(response);
    else expectRefused(response, login, 'microsoft', 'authentication_failed', [state]);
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
      expectRefused(response, login, 'microsoft', 'authentication_failed', [state, 'victim.example']);
      expect(logText()).toContain('error=MicrosoftSignInRefusedError reason=email_not_verified');
    } else {
      expectSignedIn(response);
    }
  });
});

describe('The test sign-in', () => {
  it('hands over real tokens without logging them', async () => {
    const context = await appForTenant('common');
    try {
      knownUser(context, 'lucia@example.com');
      const response = await context.app.inject({
        method: 'POST',
        url: '/api/auth/test/login',
        payload: { email: 'lucia@example.com', role: 'viewer' },
      });

      expectNothingLogged(response, 'Test sign-in completed', []);
    } finally {
      await closeTestApp(context);
    }
  });
});

describe('A disabled provider', () => {
  it.each(['google', 'microsoft'])('answers 404 on both routes: %s', async (provider) => {
    const key = `${provider.toUpperCase()}_CLIENT_ID`;
    const saved = process.env[key];
    // Both on, then this one off: an app with no provider at all does not start.
    process.env.MICROSOFT_CLIENT_ID = CLIENT_ID;
    process.env[key] = '';
    const context = await createTestApp();
    try {
      for (const path of ['', '/callback?error=access_denied', `/callback?code=${CODE}&state=s`]) {
        const response = await context.app.inject({ method: 'GET', url: `/api/auth/${provider}${path}` });
        expect(response.statusCode).toBe(404);
        expect(response.json()).toMatchObject({ code: 'NOT_FOUND' });
        expect(response.headers.location).toBeUndefined();
      }
    } finally {
      await closeTestApp(context);
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
    }
  });
});

describe('The start route', () => {
  it.each(['google', 'microsoft'] as const)('does not redirect a failure to the web app: %s', async (provider) => {
    const context = await appForTenant('common');
    try {
      const response = await context.app.inject({
        method: 'GET',
        url: `/api/auth/${provider}?error=access_denied&state=s`,
      });
      expect(response.statusCode).toBe(500);
      expect(response.headers.location).toBeUndefined();
    } finally {
      await closeTestApp(context);
    }
  });
});
