/**
 * #1406 (epic #1401): request limits, unknown-email lockouts and one-time
 * proofs are counted in PostgreSQL. Two real API processes (`src/main.ts`,
 * over HTTP, as `long-running.pg`) on one database, and the store itself
 * against it. No model, no warehouse, no provider key.
 *
 * Opt-in: runs only when SHARED_LIMITS_IT_DATABASE names a migrated, throwaway
 * database that nothing else uses (roles and settings are seeded, the three
 * tables of the limits are emptied); NEO4J_* for the API's start.
 *   SHARED_LIMITS_IT_DATABASE=shared_limits POSTGRES_HOST=127.0.0.1 NEO4J_PASSWORD=... \
 *     npx jest --config ./test/jest.config.js 'shared-limits\.pg'
 */
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { JwtService } from '@nestjs/jwt';
import { PrismaClient } from '@prisma/client';
import { exportJWK, generateKeyPair, SignJWT, type KeyLike } from 'jose';
import { PasswordHasher } from '../../src/auth/password/password-hasher';
import { countFailure } from '../../src/auth/password/lockout';
import { PostgresSharedLimitStore } from '../../src/common/shared-limits/postgres-shared-limit-store';
import { MAX_TRACKED_EMAILS } from '../../src/common/shared-limits/shared-limit-store';
import { PERMISSIONS } from '../../src/common/constants/roles.constants';
import { DEFAULT_SYSTEM_SETTINGS } from '../../src/common/types/settings.types';
import { ApiProcess, sleep, type Response } from './harness';

const database = process.env.SHARED_LIMITS_IT_DATABASE;
const describeIf = database ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: process.env.POSTGRES_PORT || '5432',
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};
const PASSWORD = 'amber-falcon-river-4471';
const WRONG = 'wrong-password-here-1';
const CLIENT_ID = 'https://app.example.com/oauth/client.json';

/** How often each status came back. */
const tally = (answers: Response[]) =>
  answers.reduce<Record<number, number>>((counts, a) => ({ ...counts, [a.status]: (counts[a.status] ?? 0) + 1 }), {});

describeIf('Shared limits across two API processes (#1406)', () => {
  jest.setTimeout(10 * 60_000);

  const db = new PrismaClient({
    datasourceUrl: `postgresql://${pg.user}:${encodeURIComponent(pg.password)}@${pg.host}:${pg.port}/${database}`,
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knecta-shared-limits-'));
  const secret = `shared-limits-${randomUUID()}-${randomUUID()}`;
  const known = `lucia.ramirez-${randomUUID()}@example.com`;
  const unknown = `mateo.ortiz-${randomUUID()}@example.com`;
  const addresses = new Set<string>();
  let lastAddress = 0;
  let a: ApiProcess;
  let b: ApiProcess;
  let knownId: string;
  let privateKey: KeyLike;

  const address = () => {
    const ip = `93.184.${Math.floor(lastAddress / 250)}.${(lastAddress++ % 250) + 1}`;
    addresses.add(ip);
    return { 'x-forwarded-for': ip };
  };
  /** Request `n` of a series, on A and B in turn. */
  const either = (n: number) => (n % 2 === 0 ? a : b);
  const signIn = (api: ApiProcess, email: string, password: string, headers = address()) =>
    api.request({ method: 'POST', url: '/auth/login', body: { email, password } }, headers);
  const emptyLimits = () =>
    db.$executeRawUnsafe('TRUNCATE rate_limit_windows, unknown_login_attempts, client_assertion_proofs');

  async function assertion(jti: string = randomUUID()): Promise<string> {
    return new SignJWT({ jti })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer(CLIENT_ID)
      .setSubject(CLIENT_ID)
      .setAudience('http://localhost:3000/api/oauth/token')
      .setIssuedAt()
      .setExpirationTime('2m')
      .sign(privateKey);
  }
  /** A refresh with a token that does not exist: `invalid_grant` once the client is authenticated. */
  const useAssertion = (api: ApiProcess, proof: string) =>
    api.request({
      method: 'POST',
      url: '/oauth/token',
      body: {
        grant_type: 'refresh_token',
        refresh_token: 'none-such',
        client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: proof,
      },
    });

  beforeAll(async () => {
    const others = ['@example.com', '@knecta.local'].map((domain) => ({ NOT: { email: { endsWith: domain } } }));
    if ((await db.user.count({ where: { AND: others } })) > 0) {
      throw new Error(`${database} holds users of a real installation: SHARED_LIMITS_IT_DATABASE must be a throwaway database`);
    }
    await emptyLimits();
    await db.auditEvent.deleteMany();
    await db.oAuthClient.deleteMany({ where: { clientId: CLIENT_ID } });

    const permissions = [];
    for (const name of Object.values(PERMISSIONS)) {
      permissions.push(await db.permission.upsert({ where: { name }, update: {}, create: { name } }));
    }
    const role = await db.role.create({
      data: {
        name: `shared-limits-${randomUUID()}`,
        rolePermissions: { create: permissions.map((p) => ({ permissionId: p.id })) },
      },
    });
    const user = await db.user.create({
      data: { email: known, isActive: true, userRoles: { create: { roleId: role.id } } },
    });
    knownId = user.id;
    await db.allowedEmail.create({ data: { email: known } });
    await db.userCredential.create({
      data: { userId: user.id, passwordHash: await new PasswordHasher().hash(PASSWORD), passwordChangedAt: new Date() },
    });
    const settings = { ...DEFAULT_SYSTEM_SETTINGS, ontologyDoctor: { schedule: { enabled: false } } } as object;
    await db.systemSettings.upsert({ where: { key: 'global' }, update: { value: settings }, create: { key: 'global', value: settings } });

    const keys = await generateKeyPair('RS256');
    privateKey = keys.privateKey;
    await db.oAuthClient.create({
      data: {
        clientId: CLIENT_ID,
        name: 'Shared limits test client',
        redirectUris: ['https://app.example.com/callback'],
        type: 'confidential',
        source: 'metadata_document',
        metadataExpiresAt: new Date(Date.now() + 60 * 60_000),
        metadata: {
          token_endpoint_auth_method: 'private_key_jwt',
          jwks: { keys: [{ ...(await exportJWK(keys.publicKey)), alg: 'RS256' }] },
        } as object,
      },
    });

    fs.mkdirSync(path.join(dir, 'storage'));
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NODE_ENV: 'test',
      OTEL_ENABLED: 'false',
      POSTGRES_HOST: pg.host,
      POSTGRES_PORT: pg.port,
      POSTGRES_USER: pg.user,
      POSTGRES_PASSWORD: pg.password,
      POSTGRES_DB: database,
      NEO4J_HOST: process.env.NEO4J_HOST || '127.0.0.1',
      NEO4J_PORT: process.env.NEO4J_PORT || '7687',
      NEO4J_USER: process.env.NEO4J_USER || 'neo4j',
      NEO4J_PASSWORD: process.env.NEO4J_PASSWORD || 'neo4j',
      JWT_SECRET: secret,
      COOKIE_SECRET: secret,
      ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      APP_URL: 'http://localhost:3000',
      LR_STORAGE: path.join(dir, 'storage'),
    };
    const token = new JwtService({ secret }).sign({ sub: user.id, email: known, roles: [role.name] }, { expiresIn: '1h' });
    [a, b] = await Promise.all(
      ['a', 'b'].map((name) => ApiProcess.start({ env, token, logFile: path.join(dir, `api-${name}.log`) })),
    );
  });

  afterAll(async () => {
    await a?.kill();
    await b?.kill();
    await db.$disconnect();
  });

  describe('a limit of N allows N requests in total', () => {
    beforeAll(async () => {
      await emptyLimits();
    });

    // One limiter of each family: a service's, a controller's, the download helper's, the Excel one.
    const families: Array<[string, number, (api: ApiProcess) => Promise<Response>]> = [
      ['the catalog (a service)', 120, (api) => api.request({ method: 'GET', url: '/catalog/connections' })],
      ['the AI usage export (a controller)', 20, (api) => api.request({ method: 'GET', url: '/ai-usage/export' })],
      ['the Answers download', 10, (api) => api.request({ method: 'GET', url: '/data-agent/answers/export?format=csv' })],
      [
        'the Excel export',
        10,
        (api) => api.request({ method: 'POST', url: '/ontologies/00000000-0000-4000-8000-000000000000/business/excel/export' }),
      ],
    ];

    it.each(families)('%s: %i over two processes, then 429 on both', async (_name, limit, send) => {
      const answers: Response[] = [];
      for (let i = 0; i < limit + 4; i++) answers.push(await send(either(i)));
      expect(answers.slice(0, limit).filter((r) => r.status === 429)).toEqual([]);
      expect(answers.slice(limit).map((r) => r.status)).toEqual([429, 429, 429, 429]);
    });

    it.each(families)('%s: 50 more than the limit at the same moment let none through', async (_name, _limit, send) => {
      const answers = await Promise.all(Array.from({ length: 50 }, (_, i) => send(either(i))));
      expect(tally(answers)).toEqual({ 429: 50 });
    });

    it('50 at the same moment over two processes let exactly N through', async () => {
      await emptyLimits();
      const exports = await Promise.all(
        Array.from({ length: 50 }, (_, i) => either(i).request({ method: 'GET', url: '/ai-usage/export' })),
      );
      expect(tally(exports)).toEqual({ 200: 20, 429: 30 });
    });

    it('sign-in: 10 per address over two processes, also when 50 arrive together', async () => {
      const one = address();
      const answers = await Promise.all(
        Array.from({ length: 50 }, (_, i) => signIn(either(i), `nobody-${i}@example.com`, WRONG, one)),
      );
      expect(tally(answers)).toEqual({ 401: 10, 429: 40 });
      expect(answers.find((r) => r.status === 429)!.body.details.retryAfterSeconds).toBeGreaterThan(0);
      expect((await signIn(a, known, PASSWORD, one)).status).toBe(429);
      expect((await signIn(b, known, PASSWORD, one)).status).toBe(429);
    });

    it('client registration: 20 per address over two processes', async () => {
      const one = address();
      const answers: Response[] = [];
      for (let i = 0; i < 22; i++) {
        answers.push(await either(i).request({ method: 'POST', url: '/oauth/register', body: {} }, one));
      }
      expect(tally(answers)).toEqual({ 400: 20, 429: 2 });
    });
  });

  describe('an unknown email and a real account', () => {
    const shape = (r: Response) => [r.status, r.body.code, r.body.message];
    const reset = async () => {
      await emptyLimits();
      await db.userCredential.update({
        where: { userId: knownId },
        data: { failedAttempts: 0, lockedUntil: null, lastFailedAt: null },
      });
    };

    it('lock after the same number of failures spread over both processes, with the same answer', async () => {
      await reset();
      const real: unknown[] = [];
      const none: unknown[] = [];
      for (let i = 0; i < 7; i++) {
        real.push(shape(await signIn(either(i), known, WRONG)));
        none.push(shape(await signIn(either(i), unknown, WRONG)));
      }
      expect(none).toEqual(real);
      expect(real.map((r: any) => r[0])).toEqual([401, 401, 401, 401, 401, 423, 423]);
      for (const api of [a, b]) {
        expect((await signIn(api, known, PASSWORD)).status).toBe(423);
        expect((await signIn(api, unknown, PASSWORD)).status).toBe(423);
      }
    });

    it('count failures that arrive together alike, and a lock is not extended', async () => {
      await reset();
      for (const email of [known, unknown]) {
        await Promise.all(Array.from({ length: 12 }, (_, i) => signIn(either(i), email, WRONG)));
        expect((await signIn(a, email, PASSWORD)).status).toBe(423);
      }
      const credential = await db.userCredential.findUniqueOrThrow({ where: { userId: knownId } });
      const rows = await db.unknownLoginAttempt.findMany();
      expect(rows).toHaveLength(1);
      // Both stop at the threshold, though 12 requests had passed the lock check.
      expect([credential.failedAttempts, rows[0].failedAttempts]).toEqual([5, 5]);
    });
  });

  describe('a one-time proof', () => {
    it('accepted by one process is refused by the other', async () => {
      const proof = await assertion();
      const first = await useAssertion(a, proof);
      expect([first.status, first.body.error]).toEqual([400, 'invalid_grant']);
      for (const api of [b, a]) {
        const again = await useAssertion(api, proof);
        expect([again.status, again.body.error]).toEqual([401, 'invalid_client']);
      }
    });

    it('received by both at the same moment is accepted once', async () => {
      for (let round = 0; round < 10; round++) {
        const proof = await assertion();
        const both = await Promise.all([useAssertion(a, proof), useAssertion(b, proof)]);
        expect(both.map((r) => r.body.error).sort()).toEqual(['invalid_client', 'invalid_grant']);
      }
    });
  });

  it('a request fails when the store cannot be reached: nothing is let through', async () => {
    for (const [table, send] of [
      ['rate_limit_windows', () => signIn(a, known, PASSWORD)],
      ['unknown_login_attempts', () => signIn(b, known, PASSWORD)],
      ['client_assertion_proofs', async () => useAssertion(a, await assertion())],
    ] as const) {
      await db.$executeRawUnsafe(`ALTER TABLE ${table} RENAME TO ${table}_away`);
      try {
        const answer = await send();
        expect(answer.status).toBeGreaterThanOrEqual(500);
        expect(answer.body.access_token).toBeUndefined();
        expect(answer.data?.accessToken).toBeUndefined();
      } finally {
        await db.$executeRawUnsafe(`ALTER TABLE ${table}_away RENAME TO ${table}`);
      }
    }
  });

  it('no row, log line or audit row holds an email or an address in clear', async () => {
    await emptyLimits();
    await signIn(a, unknown, WRONG);
    await signIn(b, known, WRONG);
    await useAssertion(a, await assertion('a-proof-id-to-look-for'));
    await sleep(500);

    const rows: string[] = [];
    for (const table of ['rate_limit_windows', 'unknown_login_attempts', 'client_assertion_proofs']) {
      const content = await db.$queryRawUnsafe<Array<{ row: string }>>(`SELECT row_to_json(t)::text AS row FROM ${table} t`);
      expect(content.length).toBeGreaterThan(0);
      rows.push(...content.map((c) => c.row));
    }
    const audits = JSON.stringify(await db.auditEvent.findMany());
    const logs = [a, b].map((api) => fs.readFileSync(api.logFile, 'utf8')).join('\n');
    const secrets = [known, unknown, known.split('@')[0], unknown.split('@')[0], 'a-proof-id-to-look-for', WRONG, ...addresses];
    for (const [where, text] of Object.entries({ rows: rows.join('\n'), audits, logs })) {
      expect({ where, found: secrets.filter((s) => text.includes(s)) }).toEqual({ where, found: [] });
    }
  });

  describe('the store', () => {
    let store: PostgresSharedLimitStore;
    beforeAll(async () => {
      store = new PostgresSharedLimitStore(db as never, { get: () => secret } as never);
      await emptyLimits();
    });
    const fail = (email: string) =>
      store.recordAttempt(email, (state) => countFailure(state, { lockoutThreshold: 5, lockoutMinutes: 15 }, new Date()));

    it('starts a new window once one ended, and keeps a live one', async () => {
      expect((await store.hit('spec', 'u', 300)).hits).toBe(1);
      const second = await store.hit('spec', 'u', 300);
      expect(second.hits).toBe(2);
      expect(second.msLeft).toBeGreaterThan(0);
      expect(second.msLeft).toBeLessThanOrEqual(300);
      await sleep(350);
      expect((await store.hit('spec', 'u', 300)).hits).toBe(1);
    });

    it('takes a proof again only after its time', async () => {
      expect(await store.useProof('p', new Date(Date.now() + 300))).toBe(true);
      expect(await store.useProof('p', new Date(Date.now() + 300))).toBe(false);
      await sleep(350);
      expect(await store.useProof('p', new Date(Date.now() + 60_000))).toBe(true);
    });

    it('keeps at most MAX_TRACKED_EMAILS unknown emails, the last that failed', async () => {
      await db.$executeRawUnsafe(`
        INSERT INTO unknown_login_attempts (email_hash, failed_attempts, last_failed_at)
        SELECT md5(i::text), 1, now() - make_interval(secs => 100 + i) FROM generate_series(1, ${MAX_TRACKED_EMAILS + 50}) AS i`);
      await fail('newest@example.com');
      await store.trimAttempts();
      // The one that was running when the row was added, and then this one.
      await store.trimAttempts();
      expect(await db.unknownLoginAttempt.count()).toBe(MAX_TRACKED_EMAILS);
      expect((await store.readAttempts('newest@example.com'))?.failedAttempts).toBe(1);
      await store.clearAttempts();
    });

    it('cleans up what no longer counts and keeps the rest', async () => {
      await emptyLimits();
      await store.hit('gone', 'u', 1);
      await store.hit('live', 'u', 60_000);
      await store.useProof('gone', new Date(Date.now() - 1000));
      await store.useProof('live', new Date(Date.now() + 60_000));
      await fail('recent@example.com');
      await db.$executeRawUnsafe(
        `INSERT INTO unknown_login_attempts (email_hash, failed_attempts, last_failed_at) VALUES ('old', 3, now() - interval '25 hours')`,
      );
      await sleep(20);
      await store.cleanup();
      expect((await db.rateLimitWindow.findMany()).map((r) => r.limiter)).toEqual(['live']);
      expect(await db.clientAssertionProof.count()).toBe(1);
      expect(await db.unknownLoginAttempt.count()).toBe(1);
    });

    it('measures the time the store adds to a request', async () => {
      const timed = async (times: number, work: (i: number) => Promise<unknown>) => {
        const all: number[] = [];
        for (let i = 0; i < times; i++) {
          const start = process.hrtime.bigint();
          await work(i);
          all.push(Number(process.hrtime.bigint() - start) / 1e6);
        }
        all.sort((x, y) => x - y);
        return `median ${all[Math.floor(times / 2)].toFixed(2)} ms, p95 ${all[Math.floor(times * 0.95)].toFixed(2)} ms`;
      };
      await db.$queryRaw`SELECT 1`;
      process.stdout.write(
        [
          '',
          `SELECT 1 (one round trip)          ${await timed(1000, () => db.$queryRaw`SELECT 1`)}`,
          `hit (a rate-limited request)       ${await timed(1000, (i) => store.hit('measure', `user-${i % 50}`, 60_000))}`,
          `readAttempts (every sign-in)       ${await timed(1000, (i) => store.readAttempts(`m${i % 50}@example.com`))}`,
          `recordAttempt (a failed sign-in)   ${await timed(300, (i) => fail(`m${i}@example.com`))}`,
          `useProof (private_key_jwt)         ${await timed(1000, (i) => store.useProof(`m${i}`, new Date(Date.now() + 60_000)))}`,
          '',
        ].join('\n'),
      );
    });
  });
});
