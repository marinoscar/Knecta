import request from 'supertest';
import {
  TestContext,
  createTestApp,
  closeTestApp,
} from '../helpers/test-app.helper';
import { resetPrismaMock } from '../mocks/prisma.mock';
import { setupBaseMocks } from '../fixtures/mock-setup.helper';
import {
  createMockAdminUser,
  createMockContributorUser,
  createMockViewerUser,
  authHeader,
} from '../helpers/auth-mock.helper';

const SHA = '0123456789abcdef0123456789abcdef01234567';

describe('About Integration', () => {
  let context: TestContext;
  const savedSha = process.env.KNECTA_GIT_SHA;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    if (savedSha === undefined) delete process.env.KNECTA_GIT_SHA;
    else process.env.KNECTA_GIT_SHA = savedSha;
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    delete process.env.KNECTA_GIT_SHA;
  });

  describe('GET /api/admin/about', () => {
    it('returns 401 without auth', async () => {
      await request(context.app.getHttpServer()).get('/api/admin/about').expect(401);
    });

    it('returns 403 for a viewer without system_settings:read', async () => {
      const viewer = await createMockViewerUser(context);
      await request(context.app.getHttpServer())
        .get('/api/admin/about')
        .set(authHeader(viewer.accessToken))
        .expect(403);
    });

    it('returns 403 for a contributor without system_settings:read', async () => {
      const contributor = await createMockContributorUser(context);
      await request(context.app.getHttpServer())
        .get('/api/admin/about')
        .set(authHeader(contributor.accessToken))
        .expect(403);
    });

    it('returns about information for an admin', async () => {
      process.env.KNECTA_GIT_SHA = SHA;
      const admin = await createMockAdminUser(context);
      context.prismaMock.$queryRaw.mockResolvedValue([
        { migration_name: '20261201000000_add_things', total: BigInt(7) },
      ]);

      const response = await request(context.app.getHttpServer())
        .get('/api/admin/about')
        .set(authHeader(admin.accessToken))
        .expect(200);

      expect(response.body.data).toMatchObject({
        api: {
          commit: SHA,
          commitShort: '0123456',
          startedAt: expect.any(String),
          uptimeSeconds: expect.any(Number),
          nodeVersion: process.version,
          environment: expect.any(String),
        },
        database: {
          status: 'up',
          latestMigration: '20261201000000_add_things',
          appliedMigrations: 7,
        },
        repository: {
          url: 'https://github.com/marinoscar/Knecta',
          commitUrl: `https://github.com/marinoscar/Knecta/commit/${SHA}`,
        },
      });
    });

    it('returns 200 with database down when the migration query fails', async () => {
      const admin = await createMockAdminUser(context);
      context.prismaMock.$queryRaw.mockRejectedValue(new Error('connect ECONNREFUSED pg.internal:5432'));

      const response = await request(context.app.getHttpServer())
        .get('/api/admin/about')
        .set(authHeader(admin.accessToken))
        .expect(200);

      expect(response.body.data.database).toEqual({
        status: 'down',
        latestMigration: null,
        appliedMigrations: null,
      });
      expect(response.body.data.api.commit).toBeNull();
      expect(JSON.stringify(response.body)).not.toContain('pg.internal');
    });
  });
});
