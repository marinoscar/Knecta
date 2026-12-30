/**
 * SMC.7 (#642): the 20 MB transport limit of the seven routes that carry a
 * generation context (every other route keeps the default), and that a body
 * that cannot be read is never repeated in an answer or a log.
 */
import request from 'supertest';
import { Logger } from '@nestjs/common';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, authHeader } from './helpers/auth-mock.helper';
import { LARGE_BODY_LIMIT } from '../src/common/body-limit/large-body';

const ID = '123e4567-e89b-12d3-a456-4266141740ff';
const BASE = '/api/semantic-models';

type Route = [method: 'post' | 'put', path: string, fields: Record<string, unknown>, textKey: string];

const ROUTES: Route[] = [
  ['put', `${BASE}/${ID}/context`, {}, 'context'],
  ['post', `${BASE}/context/measure`, {}, 'text'],
  ['post', `${BASE}/${ID}/context/impact`, {}, 'context'],
  ['post', `${BASE}/runs`, { connectionId: ID, databaseName: 'db', selectedSchemas: ['s'], selectedTables: ['s.t'], name: 'n' }, 'context'],
  ['post', `${BASE}/${ID}/runs`, { scope: 'failed_tables', contextMode: 'override' }, 'context'],
  ['post', `${BASE}/${ID}/elements/draft`, { kind: 'metric', request: 'r' }, 'context'],
  ['post', `${BASE}/${ID}/elements/${ID}/suggestions`, { target: 'synonyms' }, 'context'],
  ['post', `${BASE}/${ID}/suggestions/synonyms`, {}, 'context'],
];

/** A JSON body of exactly `bytes` bytes. */
function bodyOf(bytes: number, fields: Record<string, unknown>, textKey: string): string {
  const empty = JSON.stringify({ ...fields, [textKey]: '' }).length;
  return JSON.stringify({ ...fields, [textKey]: 'a'.repeat(bytes - empty) });
}

describe('Generation context transport limits (Integration, SMC.7)', () => {
  let context: TestContext;
  let logs: jest.SpyInstance[];

  const server = () => context.app.getHttpServer();
  const send = (method: 'post' | 'put' | 'patch', path: string, body: string, headers: Record<string, string> = {}) =>
    request(server())[method](path).set({ 'content-type': 'application/json', ...headers }).send(body);
  const logged = () => JSON.stringify(logs.flatMap((spy) => spy.mock.calls));

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    jest.restoreAllMocks();
    logs = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) => jest.spyOn(Logger.prototype, m));
  });

  it('is 20 MB', () => expect(LARGE_BODY_LIMIT).toBe(20 * 1024 * 1024));

  it.each(ROUTES)('%s %s takes exactly 20 MB and refuses one byte more', async (method, path, fields, textKey) => {
    const exact = bodyOf(LARGE_BODY_LIMIT, fields, textKey);
    expect(Buffer.byteLength(exact)).toBe(LARGE_BODY_LIMIT);
    // The body is read before the sign-in check: 401 means it was taken
    await send(method, path, exact).expect(401);

    const res = await send(method, path, bodyOf(LARGE_BODY_LIMIT + 1, fields, textKey));
    expect(res.status).toBe(413);
    expect(res.body.code).toBe('PAYLOAD_TOO_LARGE');
    expect(JSON.stringify(res.body).length).toBeLessThan(2_000);
    expect(logged()).not.toContain('aaaaaaaa');
  });

  it('a context of several megabytes is read and measured', async () => {
    const user = await createMockContributorUser(context);
    const res = await send('post', `${BASE}/context/measure`, JSON.stringify({ text: 'a'.repeat(5_000_000) }), authHeader(user.accessToken)).expect(200);
    expect(res.body.data.characters).toBe(5_000_000);
  });

  it.each([
    ['patch', `${BASE}/${ID}`],
    ['post', `${BASE}/${ID}/elements/check`],
    ['post', `${BASE}/${ID}/import`],
  ] as const)('%s %s still refuses 2 MB', async (method, path) => {
    const res = await send(method, path, bodyOf(2 * 1024 * 1024, {}, 'context'));
    expect(res.status).toBe(413);
  });

  it.each([
    ['unquoted', '{"text": CTXSECRET}'],
    ['cut short', '{"text":"CTXSECRET'],
    ['trailing text', '{"text":"a"}CTXSECRET'],
    ['long and cut short', `{"text":"${'CTXSECRET '.repeat(1000)}`],
  ])('a body that is not JSON (%s) is 400 and repeated nowhere', async (_name, body) => {
    const res = await send('post', `${BASE}/context/measure`, body);
    expect(res.status).toBe(400);
    expect(res.text).not.toContain('CTXSECRET');
    expect(logged()).not.toContain('CTXSECRET');
  });

  it('a body that fails validation is not repeated either', async () => {
    const user = await createMockContributorUser(context);
    for (const body of [{ text: 'CTXSECRET', parts: [] }, { parts: [{ kind: 'text', text: 'CTXSECRET\u0000' }] }, { parts: [{ kind: 'CTXSECRET', text: 'CTXSECRET' }] }]) {
      const res = await send('post', `${BASE}/context/measure`, JSON.stringify(body), authHeader(user.accessToken)).expect(400);
      expect(res.text).not.toContain('CTXSECRET');
    }
    expect(logged()).not.toContain('CTXSECRET');
  });
});
