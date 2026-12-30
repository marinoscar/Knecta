/**
 * ACC.2 (#1376): who may call the groups API and the search for people and
 * groups, and what they accept, on the mocked database. The behaviour on
 * PostgreSQL is in access-groups.pg.integration.spec.ts.
 */
import { randomUUID } from 'crypto';
import request from 'supertest';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { authHeader, createMockAdminUser, createMockContributorUser, createMockViewerUser, type TestUser } from './helpers/auth-mock.helper';
import { prismaRow } from './helpers/prisma-row.helper';
import { closeTestApp, createTestApp, type TestContext } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const ROUTES: [Method, string, object?][] = [
  ['get', '/api/groups'],
  ['get', `/api/groups/${ID}`],
  ['post', '/api/groups', { name: 'Finance' }],
  ['patch', `/api/groups/${ID}`, { name: 'Finance' }],
  ['put', `/api/groups/${ID}/members`, { memberIds: [] }],
  ['delete', `/api/groups/${ID}`],
];

describe('Groups and access subjects: access and validation (#1376)', () => {
  let context: TestContext;
  let db: any;
  let admin: TestUser;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  }, 60000);

  afterAll(() => closeTestApp(context));

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    db = context.prismaMock;
    db.$queryRaw.mockResolvedValue([]);
    admin = await createMockAdminUser(context);
  });

  const send = (method: Method, url: string, token: string, body?: object) =>
    request(context.app.getHttpServer())[method](url).set(authHeader(token)).send(body);

  /** The statements of the search; the application's own timers send raw statements too (#1459). */
  const searches = () => db.$queryRaw.mock.calls.filter(([sql]: any[]) => String(sql.strings ?? sql).includes('FROM user_groups g'));

  const expectNothingWritten = () => {
    for (const write of [db.userGroup.create, db.userGroup.update, db.userGroup.delete, db.userGroupMember.createMany, db.userGroupMember.deleteMany]) {
      expect(write).not.toHaveBeenCalled();
    }
  };

  it.each([
    ['contributor', createMockContributorUser],
    ['viewer', createMockViewerUser],
  ])('refuses a %s on every groups route with 403', async (_role, createUser) => {
    const user = await createUser(context);
    for (const [method, url, body] of ROUTES) {
      const res = await send(method, url, user.accessToken, body);
      expect([method, url, res.status]).toEqual([method, url, 403]);
    }
    expectNothingWritten();
  });

  it('refuses a personal access token of an administrator where a web session is needed', async () => {
    const owner = await db.user.findUnique({ where: { id: admin.id } });
    db.personalAccessToken.findUnique.mockResolvedValue({ id: randomUUID(), revokedAt: null, expiresAt: new Date(Date.now() + 60_000), user: owner });
    db.personalAccessToken.update.mockResolvedValue({});
    const token = 'pat_0123456789';

    for (const [method, url, body] of ROUTES.filter(([method]) => ['post', 'put', 'delete'].includes(method))) {
      const res = await send(method, url, token, body);
      expect([method, res.status, res.body.code]).toEqual([method, 403, 'WEB_SESSION_REQUIRED']);
    }
    expectNothingWritten();
    // The token works on a route that only reads
    db.$queryRaw.mockImplementation(async (sql: TemplateStringsArray) => (sql.join('').includes('AS total') ? [{ total: 0 }] : []));
    db.userGroup.findMany.mockResolvedValue([]);
    expect((await send('get', '/api/groups', token)).status).toBe(200);
  });

  it.each<[string, Method, string, object?]>([
    ['no name', 'post', '/api/groups', {}],
    ['a blank name', 'post', '/api/groups', { name: '   ' }],
    ['a name of 81 characters', 'post', '/api/groups', { name: 'x'.repeat(81) }],
    ['a description of 301 characters', 'post', '/api/groups', { name: 'x', description: 'x'.repeat(301) }],
    ['501 members', 'post', '/api/groups', { name: 'x', memberIds: Array(501).fill(ID) }],
    ['a member that is no UUID', 'post', '/api/groups', { name: 'x', memberIds: ['me'] }],
    ['an unknown key', 'post', '/api/groups', { name: 'x', members: [] }],
    ['a blank new name', 'patch', `/api/groups/${ID}`, { name: ' ' }],
    ['a null name', 'patch', `/api/groups/${ID}`, { name: null }],
    ['members through an update', 'patch', `/api/groups/${ID}`, { memberIds: [] }],
    ['no member list', 'put', `/api/groups/${ID}/members`, {}],
    ['501 members replaced', 'put', `/api/groups/${ID}/members`, { memberIds: Array(501).fill(ID) }],
    ['an id that is no UUID', 'get', '/api/groups/nothing'],
    ['page 0', 'get', '/api/groups?page=0'],
    ['a page size of 101', 'get', '/api/groups?pageSize=101'],
    ['a filter of 201 characters', 'get', `/api/groups?q=${'x'.repeat(201)}`],
    ['no search text', 'get', '/api/access/subjects'],
    ['a search text of 1 character', 'get', '/api/access/subjects?q=a'],
    ['a search text of 1 character and spaces', 'get', '/api/access/subjects?q=%20a%20'],
    ['a limit of 0', 'get', '/api/access/subjects?q=ab&limit=0'],
    ['a limit of 21', 'get', '/api/access/subjects?q=ab&limit=21'],
  ])('answers 400 to %s', async (...[, method, url, body]) => {
    // Rows without a body: named parameters would give the fourth one jest's `done`
    expect((await send(method, url, admin.accessToken, body)).status).toBe(400);
    expectNothingWritten();
  });

  /** A viewer with exactly these permissions. */
  async function userWith(...permissions: string[]) {
    const user = await createMockViewerUser(context, `${randomUUID()}@example.com`);
    const row = await db.user.findUnique({ where: { id: user.id } });
    row.userRoles[0].role.rolePermissions = permissions.map((name) => ({ permission: { name } }));
    return user;
  }

  it.each(['connections:write', 'semantic_models:write', 'ontologies:write'])('lets %s alone search people and groups', async (permission) => {
    const user = await userWith(permission);
    db.$queryRaw.mockResolvedValue([prismaRow('UserGroup', { id: ID, name: 'Finance' })].map(({ id, name }) => ({ kind: 'group', id, name, email: null, members: 0 })));
    const res = await send('get', '/api/access/subjects?q=fin', user.accessToken);
    expect([res.status, res.body.data]).toEqual([200, [{ kind: 'group', id: ID, name: 'Finance', detail: 0 }]]);
  });

  it('refuses the search to a viewer, to reading permissions and to users:write', async () => {
    const users = [await createMockViewerUser(context), await userWith('users:write', 'connections:read', 'ontologies:read', 'semantic_models:read')];
    for (const user of users) {
      expect((await send('get', '/api/access/subjects?q=fin', user.accessToken)).status).toBe(403);
    }
    expect(searches()).toHaveLength(0);
  });

  it('answers 429 to the 61st search of a minute, per user', async () => {
    const user = await userWith('ontologies:write');
    for (let i = 0; i < 60; i++) {
      expect((await send('get', '/api/access/subjects?q=fin', user.accessToken)).status).toBe(200);
    }
    const res = await send('get', '/api/access/subjects?q=fin', user.accessToken);
    expect([res.status, res.body.code]).toEqual([429, 'RATE_LIMITED']);
    expect(res.body.details.retryAfterSeconds).toBeGreaterThan(0);
    expect(searches()).toHaveLength(60);
    expect((await send('get', '/api/access/subjects?q=fin', admin.accessToken)).status).toBe(200);
  });
});
