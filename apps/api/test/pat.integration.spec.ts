import request from 'supertest';
import { randomUUID } from 'crypto';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks, setupMockUserList } from './fixtures/mock-setup.helper';
import {
  createMockAdminUser,
  createMockContributorUser,
  authHeader,
  TestUser,
} from './helpers/auth-mock.helper';

/**
 * In-memory stand-in for the personalAccessToken delegate on the shared Prisma
 * mock. Supports only the query shapes PatService uses. `resolveToken`'s user
 * graph comes from the mocked user registry (user.findUnique).
 */
function installPatStore(prismaMock: any): Map<string, any> {
  const rows = new Map<string, any>();
  const d = prismaMock.personalAccessToken;

  d.create.mockImplementation(async ({ data }: any) => {
    const row = {
      id: randomUUID(),
      lastUsedAt: null,
      revokedAt: null,
      createdAt: new Date(),
      ...data,
    };
    rows.set(row.id, row);
    return row;
  });
  d.findMany.mockImplementation(async ({ where, select }: any) => {
    const list = [...rows.values()]
      .filter((r) => r.userId === where.userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    if (!select) return list;
    return list.map((r) => Object.fromEntries(Object.keys(select).map((k) => [k, r[k]])));
  });
  d.findFirst.mockImplementation(async ({ where }: any) => {
    const r = rows.get(where.id);
    return r && r.userId === where.userId ? r : null;
  });
  d.findUnique.mockImplementation(async ({ where }: any) => {
    const r = [...rows.values()].find((x) => x.tokenHash === where.tokenHash);
    if (!r) return null;
    const user = await prismaMock.user.findUnique({ where: { id: r.userId } });
    return { ...r, user };
  });
  d.update.mockImplementation(async ({ where, data }: any) => {
    const r = rows.get(where.id);
    if (!r) throw new Error('not found');
    Object.assign(r, data);
    return r;
  });
  d.delete.mockImplementation(async ({ where }: any) => {
    const r = rows.get(where.id);
    rows.delete(where.id);
    return r;
  });
  return rows;
}

describe('Personal access tokens (HTTP)', () => {
  let context: TestContext;
  let rows: Map<string, any>;
  let owner: TestUser;
  let other: TestUser;
  let admin: TestUser;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    rows = installPatStore(context.prismaMock);
    owner = await createMockContributorUser(context, 'owner@example.com');
    other = await createMockContributorUser(context, 'other@example.com');
    admin = await createMockAdminUser(context, 'admin@example.com');
  });

  const server = () => context.app.getHttpServer();

  async function createPat(user: TestUser, name = 'ci') {
    const res = await request(server())
      .post('/api/pat')
      .set(authHeader(user.accessToken))
      .send({ name, durationValue: 7, durationUnit: 'days' });
    return res;
  }

  describe('create and list (web JWT)', () => {
    it('creates a token: pat_ + 64 hex, shown once', async () => {
      const res = await createPat(owner);

      expect(res.status).toBe(201);
      const body = res.body.data ?? res.body;
      expect(body.token).toMatch(/^pat_[0-9a-f]{64}$/);
      expect(body.name).toBe('ci');
      expect(body.tokenPrefix).toBe(body.token.slice(0, 8));
    });

    it('lists tokens without the token or its hash', async () => {
      const created = (await createPat(owner)).body;
      const raw = (created.data ?? created).token as string;

      const res = await request(server()).get('/api/pat').set(authHeader(owner.accessToken)).expect(200);

      const list = res.body.data ?? res.body;
      expect(list).toHaveLength(1);
      expect(list[0]).not.toHaveProperty('token');
      expect(list[0]).not.toHaveProperty('tokenHash');
      expect(JSON.stringify(res.body)).not.toContain(raw);
    });

    it('rejects an invalid body with 400', async () => {
      await request(server())
        .post('/api/pat')
        .set(authHeader(owner.accessToken))
        .send({ name: '' })
        .expect(400);
    });
  });

  describe('using a PAT as a bearer token', () => {
    async function rawFor(user: TestUser): Promise<string> {
      const res = await createPat(user);
      return (res.body.data ?? res.body).token;
    }

    it('authenticates GET /api/auth/me as the owner', async () => {
      const raw = await rawFor(owner);

      const res = await request(server()).get('/api/auth/me').set(authHeader(raw)).expect(200);

      const me = res.body.data ?? res.body;
      expect(me.email).toBe('owner@example.com');
    });

    it('applies the owner roles: 403 on an admin route for a contributor', async () => {
      const raw = await rawFor(owner);

      await request(server()).get('/api/users').set(authHeader(raw)).expect(403);
    });

    it('applies the owner roles: an admin owner passes the admin route', async () => {
      const raw = await rawFor(admin);
      setupMockUserList([{ email: 'admin@example.com', roleName: 'admin' }]);
      // Nobody owns an item
      context.prismaMock.$queryRaw.mockResolvedValue([]);

      const res = await request(server()).get('/api/users').set(authHeader(raw));

      expect(res.status).toBe(200);
    });

    it('401 for an unknown PAT', async () => {
      await request(server())
        .get('/api/auth/me')
        .set(authHeader(`pat_${'0'.repeat(64)}`))
        .expect(401);
    });

    it('401 for a revoked PAT', async () => {
      const created = (await createPat(owner)).body;
      const { token, id } = created.data ?? created;
      await request(server()).delete(`/api/pat/${id}`).set(authHeader(owner.accessToken)).expect(204);

      await request(server()).get('/api/auth/me').set(authHeader(token)).expect(401);
    });

    it('401 for an expired PAT', async () => {
      const created = (await createPat(owner)).body;
      const { token, id } = created.data ?? created;
      rows.get(id).expiresAt = new Date(Date.now() - 1000);

      await request(server()).get('/api/auth/me').set(authHeader(token)).expect(401);
    });
  });

  describe('where a PAT is refused', () => {
    it('403 on POST /api/oauth/requests/:id/decision', async () => {
      const created = (await createPat(owner)).body;
      const { token } = created.data ?? created;

      await request(server())
        .post(`/api/oauth/requests/${randomUUID()}/decision`)
        .set(authHeader(token))
        .send({ approve: true, scopes: ['ontologies:read'] })
        .expect(403);
    });

    it('401 on POST /api/data-agent/mcp', async () => {
      const created = (await createPat(owner)).body;
      const { token } = created.data ?? created;

      await request(server())
        .post('/api/data-agent/mcp')
        .set(authHeader(token))
        .send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
        .expect(401);
    });
  });

  describe('revoke and permanent delete', () => {
    it('409 deleting an active token permanently', async () => {
      const created = (await createPat(owner)).body;
      const { id } = created.data ?? created;

      await request(server()).delete(`/api/pat/${id}/permanent`).set(authHeader(owner.accessToken)).expect(409);
      expect(rows.has(id)).toBe(true);
    });

    it('deletes a revoked token permanently (204)', async () => {
      const created = (await createPat(owner)).body;
      const { id } = created.data ?? created;
      await request(server()).delete(`/api/pat/${id}`).set(authHeader(owner.accessToken)).expect(204);

      await request(server()).delete(`/api/pat/${id}/permanent`).set(authHeader(owner.accessToken)).expect(204);
      expect(rows.has(id)).toBe(false);
    });

    it("404 revoking another user's token, and it stays active", async () => {
      const created = (await createPat(owner)).body;
      const { id } = created.data ?? created;

      await request(server()).delete(`/api/pat/${id}`).set(authHeader(other.accessToken)).expect(404);
      expect(rows.get(id).revokedAt).toBeNull();
    });

    it('404 revoking an already revoked token', async () => {
      const created = (await createPat(owner)).body;
      const { id } = created.data ?? created;
      await request(server()).delete(`/api/pat/${id}`).set(authHeader(owner.accessToken)).expect(204);

      await request(server()).delete(`/api/pat/${id}`).set(authHeader(owner.accessToken)).expect(404);
    });
  });
});
