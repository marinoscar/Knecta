/**
 * Helpers for the password sign-in end-to-end tests on a real PostgreSQL
 * (epic #381, AUTH.11, issue #392). Opt-in like the benchmark end-to-end test:
 * the specs run only when AUTH_E2E_IT=1 and skip otherwise, so the normal
 * suite needs no database.
 *
 *   AUTH_E2E_IT=1 AUTH_E2E_PG_HOST=127.0.0.1 AUTH_E2E_PG_USER=postgres AUTH_E2E_PG_PASSWORD=postgres \
 *   npx jest --config ./test/jest.config.js auth-pg -w 1
 *
 * The user needs the right to create and drop databases. Every spec makes its
 * own throwaway database (`knecta_auth_e2e_<name>`), migrates it with
 * `prisma migrate deploy`, seeds the roles and permissions, and drops it.
 *
 * The API reads its environment when `AppModule` is first imported, so a spec
 * sets `process.env` first and calls {@link bootRealApp} afterwards: the
 * application is imported lazily here, never at the top of this file.
 */
import { execFileSync } from 'child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'fs';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { TestingModule } from '@nestjs/testing';

export const authPgEnabled = process.env.AUTH_E2E_IT === '1';
/** `describe` when the opt-in switch is on, `describe.skip` otherwise. */
export const describeAuthPg = authPgEnabled ? describe : describe.skip;

const API_DIR = resolve(__dirname, '../..');

export const pgSettings = {
  // Not POSTGRES_*: test/setup.ts loads .env.test, which points those at another server.
  host: process.env.AUTH_E2E_PG_HOST || '127.0.0.1',
  port: parseInt(process.env.AUTH_E2E_PG_PORT || '5432', 10),
  user: process.env.AUTH_E2E_PG_USER || 'postgres',
  password: process.env.AUTH_E2E_PG_PASSWORD || 'postgres',
};

export function databaseName(suffix: string): string {
  return `knecta_auth_e2e_${suffix}`;
}

function databaseEnv(database: string): NodeJS.ProcessEnv {
  const url = `postgresql://${pgSettings.user}:${pgSettings.password}@${pgSettings.host}:${pgSettings.port}/${database}`;
  return {
    ...process.env,
    NODE_ENV: 'test',
    POSTGRES_HOST: pgSettings.host,
    POSTGRES_PORT: String(pgSettings.port),
    POSTGRES_USER: pgSettings.user,
    POSTGRES_PASSWORD: pgSettings.password,
    POSTGRES_DB: database,
    DATABASE_URL: url,
    // The seed adds this email to the allowlist with the generated client,
    // which a database on an older schema cannot take.
    INITIAL_ADMIN_EMAIL: '',
  };
}

async function adminClient(): Promise<Client> {
  const client = new Client({ ...pgSettings, database: 'postgres' });
  await client.connect();
  return client;
}

/** Drops and creates an empty database. */
export async function createFreshDatabase(database: string): Promise<void> {
  const client = await adminClient();
  try {
    await client.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await client.query(`CREATE DATABASE "${database}"`);
  } finally {
    await client.end();
  }
}

export async function dropDatabase(database: string): Promise<void> {
  const client = await adminClient();
  try {
    await client.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  } finally {
    await client.end();
  }
}

/**
 * `prisma migrate deploy`. With `exclude`, only the migrations whose folder
 * name is not listed are applied (a copy of the migrations folder in a
 * temporary directory), which is how the upgrade test builds the database of
 * the release before this epic.
 */
export function migrateDatabase(database: string, options: { exclude?: string[] } = {}): void {
  const env = databaseEnv(database);
  if (!options.exclude || options.exclude.length === 0) {
    execFileSync(process.execPath, ['scripts/prisma-env.js', 'migrate', 'deploy'], {
      cwd: API_DIR,
      env,
      stdio: 'pipe',
    });
    return;
  }
  const work = mkdtempSync(join(tmpdir(), 'knecta-migrations-'));
  try {
    const migrations = join(API_DIR, 'prisma/migrations');
    mkdirSync(join(work, 'migrations'));
    for (const entry of readdirSync(migrations, { withFileTypes: true })) {
      if (options.exclude.includes(entry.name)) continue;
      cpSync(join(migrations, entry.name), join(work, 'migrations', entry.name), { recursive: true });
    }
    cpSync(join(API_DIR, 'prisma/schema.prisma'), join(work, 'schema.prisma'));
    const prismaCli = require.resolve('prisma/build/index.js', { paths: [API_DIR] });
    execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy', '--schema', join(work, 'schema.prisma')], {
      cwd: API_DIR,
      env,
      stdio: 'pipe',
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Roles, permissions and default system settings, as `npm run prisma:seed`. */
export function seedDatabase(database: string): void {
  execFileSync(process.execPath, ['scripts/prisma-env.js', 'db', 'seed'], {
    cwd: API_DIR,
    env: databaseEnv(database),
    stdio: 'pipe',
  });
}

/** Opens a plain `pg` client on the database (the tests read tables directly). */
export async function openClient(database: string): Promise<Client> {
  const client = new Client({ ...pgSettings, database });
  await client.connect();
  return client;
}

/**
 * Points the API at `database` and clears the sign-in variables a spec does
 * not set itself, so a stray value in the developer's shell or in
 * `.env.test` never changes which methods are on.
 */
export function useEnvironment(database: string, env: Record<string, string | undefined>): void {
  const base: Record<string, string | undefined> = {
    NODE_ENV: 'test',
    POSTGRES_HOST: pgSettings.host,
    POSTGRES_PORT: String(pgSettings.port),
    POSTGRES_USER: pgSettings.user,
    POSTGRES_PASSWORD: pgSettings.password,
    POSTGRES_DB: database,
    POSTGRES_SSL: 'false',
    JWT_SECRET: 'auth-e2e-secret-key-minimum-32-characters-long',
    ENCRYPTION_KEY: 'auth-e2e-encryption-key-32bytes!',
    APP_URL: 'http://localhost:8319',
    // Retired by #477 (only warns); cleared so a stray value changes nothing.
    AUTH_PASSWORD_ENABLED: undefined,
    INITIAL_ADMIN_AUTH: undefined,
    INITIAL_ADMIN_PASSWORD: undefined,
    INITIAL_ADMIN_EMAIL: undefined,
    GOOGLE_CLIENT_ID: undefined,
    GOOGLE_CLIENT_SECRET: undefined,
    GOOGLE_CALLBACK_URL: undefined,
    MICROSOFT_CLIENT_ID: undefined,
    MICROSOFT_CLIENT_SECRET: undefined,
    OTEL_ENABLED: 'false',
    ...env,
  };
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

// ---------------------------------------------------------------------------
// Capturing what the process writes, to prove no secret reaches a log
// ---------------------------------------------------------------------------

/**
 * Collects everything the process writes to stdout and stderr, the console
 * and file descriptors 1 and 2 (the Nest logger and the Fastify request
 * logger) while it is started.
 */
export class OutputCapture {
  private chunks: string[] = [];
  private restores: Array<() => void> = [];

  start(): void {
    const keep = (chunk: unknown) => {
      if (typeof chunk === 'string') this.chunks.push(chunk);
      else if (chunk instanceof Uint8Array) this.chunks.push(Buffer.from(chunk).toString('utf8'));
      else if (chunk !== undefined) this.chunks.push(String(chunk));
    };
    for (const stream of [process.stdout, process.stderr] as const) {
      const original = stream.write.bind(stream);
      (stream as any).write = (chunk: unknown, ...rest: unknown[]) => {
        keep(chunk);
        return (original as any)(chunk, ...rest);
      };
      this.restores.push(() => {
        (stream as any).write = original;
      });
    }
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      const original = console[method];
      (console as any)[method] = (...args: unknown[]) => {
        keep(args.map((a) => (typeof a === 'string' ? a : safeStringify(a))).join(' '));
        return (original as any).apply(console, args);
      };
      this.restores.push(() => {
        (console as any)[method] = original;
      });
    }
    const writeSync = fs.writeSync;
    (fs as any).writeSync = (fd: number, data: unknown, ...rest: unknown[]) => {
      if (fd === 1 || fd === 2) keep(data);
      return (writeSync as any)(fd, data, ...rest);
    };
    this.restores.push(() => {
      (fs as any).writeSync = writeSync;
    });
    const write = fs.write;
    (fs as any).write = (fd: number, data: unknown, ...rest: unknown[]) => {
      if (fd === 1 || fd === 2) keep(data);
      return (write as any)(fd, data, ...rest);
    };
    this.restores.push(() => {
      (fs as any).write = write;
    });
  }

  stop(): void {
    for (const restore of this.restores.reverse()) restore();
    this.restores = [];
  }

  get text(): string {
    return this.chunks.join('');
  }

  /**
   * `text` without the times the request logger takes (`time`, `responseTime`),
   * for a search for a number: a measured time can hold any digits.
   */
  get textWithoutTimings(): string {
    return this.text.replace(/("level":\d+,"time":)\d+/g, '$1null').replace(/("responseTime":)\d+(\.\d+)?(e-\d+)?/g, '$1null');
  }
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

// ---------------------------------------------------------------------------
// The application and a small HTTP client
// ---------------------------------------------------------------------------

export interface RealApp {
  app: NestFastifyApplication;
  module: TestingModule;
  /** Everything the process wrote, from just before the application started. */
  output: OutputCapture;
  close(): Promise<void>;
}

export interface BootOptions {
  /**
   * Replaces `GoogleOAuthGuard`: the callback route then signs in the profile
   * returned by this function instead of calling Google (the mocked provider).
   */
  googleProfile?: () => { id: string; email: string; displayName: string; picture?: string };
  /** Replaces further providers, such as a clock a test moves. */
  providers?: { provide: unknown; useValue: unknown }[];
  /** `neo4j`: the graph services stay real (NEO4J_* of the environment). */
  graph?: 'neo4j';
  /** Registers the multipart plugin as `main.ts` does, for the routes that take an upload. */
  multipart?: boolean;
  /**
   * What the Ontology Doctor's graph check reads: counts that match PostgreSQL
   * (default), or whatever the application's Neo4j service gives.
   */
  graphCounts?: 'postgres' | 'neo4j';
}

/**
 * Boots the real application (Fastify, every module, the real PostgreSQL) as
 * `main.ts` does: the cookie plugin and the `api` prefix. Neo4j is replaced
 * by an inert stub: nothing in these tests reaches it. `process.env` must be
 * set (see {@link useEnvironment}) before the call.
 */
export async function bootRealApp(options: BootOptions = {}): Promise<RealApp> {
  const output = new OutputCapture();
  output.start();

  // Imported here because the configuration is read when AppModule is loaded.
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { Test } = require('@nestjs/testing');
  const { FastifyAdapter } = require('@nestjs/platform-fastify');
  const fastifyCookie = require('@fastify/cookie').default;
  const { AppModule } = require('../../src/app.module');
  const { NeoGraphService } = require('../../src/neo-graph/neo-graph.service');
  const { NeoVectorService } = require('../../src/neo-graph/neo-vector.service');
  const { NeoOntologyService } = require('../../src/ontologies/neo-ontology.service');
  const { PrismaService } = require('../../src/prisma/prisma.service');
  const { GraphCountReader } = require('../../src/ontologies/doctor/graph-count-reader.service');
  const { graphCountsOfPostgres } = require('./doctor-pg.helper');
  const { GoogleOAuthGuard } = require('../../src/auth/guards/google-oauth.guard');
  const { FASTIFY_LOGGER_OPTIONS } = require('../../src/common/logger/redact-url');
  /* eslint-enable @typescript-eslint/no-var-requires */

  const session = { run: jest.fn(), close: jest.fn().mockResolvedValue(undefined), executeRead: jest.fn(), executeWrite: jest.fn() };
  const builder = Test.createTestingModule({ imports: [AppModule] });
  if (options.graph !== 'neo4j') {
    builder
      .overrideProvider(NeoGraphService)
      .useValue({
        onModuleInit: jest.fn().mockResolvedValue(undefined),
        onModuleDestroy: jest.fn().mockResolvedValue(undefined),
        getSession: jest.fn().mockReturnValue(session),
        readTransaction: jest.fn(),
        writeTransaction: jest.fn(),
        verifyConnectivity: jest.fn().mockResolvedValue(undefined),
        getDriver: jest.fn().mockReturnValue({ session: jest.fn().mockReturnValue(session), close: jest.fn() }),
      })
      .overrideProvider(NeoVectorService)
      .useValue({ ensureVectorIndex: jest.fn().mockResolvedValue(undefined) })
      .overrideProvider(NeoOntologyService)
      .useValue({});
  }
  if (options.graphCounts !== 'neo4j') {
    builder.overrideProvider(GraphCountReader).useFactory({ factory: graphCountsOfPostgres, inject: [PrismaService] });
  }
  if (options.googleProfile) {
    const profile = options.googleProfile;
    builder.overrideGuard(GoogleOAuthGuard).useValue({
      canActivate: (context: any) => {
        context.switchToHttp().getRequest().user = profile();
        return true;
      },
    });
  }
  for (const { provide, useValue } of options.providers ?? []) builder.overrideProvider(provide).useValue(useValue);
  const module: TestingModule = await builder.compile();

  // The request logger of main.ts (URLs redacted), so its output is captured too.
  const app = module.createNestApplication(new FastifyAdapter({ logger: FASTIFY_LOGGER_OPTIONS })) as NestFastifyApplication;
  await app.register(fastifyCookie, { secret: process.env.COOKIE_SECRET || process.env.JWT_SECRET });
  if (options.multipart) await app.register(require('@fastify/multipart'), { limits: { fileSize: 100 * 1024 * 1024, files: 1 } });
  app.setGlobalPrefix('api');
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  // Listen once: supertest otherwise opens and closes this server around each request, cutting off concurrent ones (ECONNRESET)
  await app.listen(0, '127.0.0.1');
  // The cron of the Ontology Doctor fires on the quarter hour: a check-up of its own would be in the way of a test's
  const { SchedulerRegistry } = require('@nestjs/schedule') as typeof import('@nestjs/schedule');
  module.get(SchedulerRegistry, { strict: false }).getCronJob('ontology-doctor-schedule').stop();

  return {
    app,
    module,
    output,
    close: async () => {
      await app.close();
      output.stop();
    },
  };
}

/** One signed-in browser: an access token and the refresh cookie. */
export interface Session {
  accessToken: string;
  /** The `refresh_token=...` pair for the Cookie header. */
  cookie: string;
}

export function refreshCookieOf(res: request.Response): string | undefined {
  const cookies = ([] as string[]).concat((res.headers['set-cookie'] as unknown as string[]) ?? []);
  const found = cookies.find((c) => c.startsWith('refresh_token='));
  return found?.split(';')[0];
}

/** Decodes the payload of a JWT (no verification). */
export function jwtPayload(token: string): Record<string, any> {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
}

/**
 * A client for the application. Every request body, response body and
 * response header is also kept in `transcript`, which the security tests
 * search for secrets.
 */
export class ApiClient {
  readonly transcript: string[] = [];
  private ipCounter = 0;

  constructor(private readonly app: NestFastifyApplication) {}

  /** A distinct public client address per call: the sign-in rate limit is per address. */
  nextAddress(): string {
    this.ipCounter++;
    return `11.${(this.ipCounter >> 16) & 255}.${(this.ipCounter >> 8) & 255}.${this.ipCounter & 255}`;
  }

  async send(
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    path: string,
    options: { token?: string; cookie?: string; body?: unknown; ip?: string; headers?: Record<string, string> } = {},
  ): Promise<request.Response> {
    let req = request(this.app.getHttpServer())[method](path).set('X-Forwarded-For', options.ip ?? this.nextAddress());
    if (options.token) req = req.set('Authorization', `Bearer ${options.token}`);
    if (options.cookie) req = req.set('Cookie', options.cookie);
    for (const [k, v] of Object.entries(options.headers ?? {})) req = req.set(k, v);
    const res = options.body === undefined ? await req : await req.send(options.body as object);
    this.transcript.push(
      JSON.stringify({ method, path, status: res.status, headers: res.headers, body: res.text }),
    );
    return res;
  }

  login(email: string, password: string, ip?: string): Promise<request.Response> {
    return this.send('post', '/api/auth/login', { body: { email, password }, ip });
  }

  /** Signs in and returns the session; fails the test when the sign-in is refused. */
  async signIn(email: string, password: string): Promise<Session & { passwordChangeRequired: boolean }> {
    const res = await this.login(email, password);
    if (res.status !== 200) throw new Error(`Sign-in of ${email} answered ${res.status}: ${res.text}`);
    const cookie = refreshCookieOf(res);
    if (!cookie) throw new Error('No refresh cookie on the sign-in response');
    return {
      accessToken: res.body.data.accessToken,
      cookie,
      passwordChangeRequired: res.body.data.passwordChangeRequired,
    };
  }

  /** POST /api/auth/refresh with the session's cookie; returns the response. */
  refresh(session: Pick<Session, 'cookie'>): Promise<request.Response> {
    return this.send('post', '/api/auth/refresh', { cookie: session.cookie });
  }

  /** POST /api/auth/refresh and returns the session it yields. */
  async renew(session: Pick<Session, 'cookie'>): Promise<Session> {
    const res = await this.refresh(session);
    if (res.status !== 200) throw new Error(`Refresh answered ${res.status}: ${res.text}`);
    const body = res.body.data ?? res.body;
    return { accessToken: body.accessToken, cookie: refreshCookieOf(res) ?? session.cookie };
  }

  /**
   * GET /api/auth/google/callback (the provider is mocked by the guard). The API
   * answers with a redirect to the web app: a token in the fragment on success,
   * an error in the query otherwise.
   */
  async googleCallback(): Promise<{ session?: Session; error?: string; status: number }> {
    const res = await this.send('get', '/api/auth/google/callback');
    const location = res.headers.location ? new URL(res.headers.location, 'http://localhost') : null;
    const token = new URLSearchParams(location?.hash.slice(1)).get('token');
    const cookie = refreshCookieOf(res);
    if (token && cookie) return { session: { accessToken: token, cookie }, status: res.status };
    return { error: location?.searchParams.get('error') ?? undefined, status: res.status };
  }

  as(session: Pick<Session, 'accessToken' | 'cookie'>) {
    const opts = (o: { body?: unknown } = {}) => ({ token: session.accessToken, cookie: session.cookie, ...o });
    return {
      get: (path: string) => this.send('get', path, opts()),
      post: (path: string, body?: unknown) => this.send('post', path, opts({ body })),
      put: (path: string, body?: unknown) => this.send('put', path, opts({ body })),
      patch: (path: string, body?: unknown) => this.send('patch', path, opts({ body })),
      delete: (path: string) => this.send('delete', path, opts()),
    };
  }
}

/** Everything but the parts that legitimately differ between two requests. */
export function comparableResponse(res: request.Response): string {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(res.headers)) {
    const lower = name.toLowerCase();
    if (['date', 'x-request-id', 'set-cookie', 'connection', 'keep-alive'].includes(lower)) continue;
    headers[lower] = String(value);
  }
  const body = res.text.replace(/"timestamp":"[^"]*"/g, '"timestamp":"<time>"');
  return JSON.stringify({ status: res.status, headers: Object.fromEntries(Object.entries(headers).sort()), body });
}
