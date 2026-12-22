import request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from '../helpers/test-app.helper';
import { resetPrismaMock } from '../mocks/prisma.mock';
import { setupBaseMocks } from '../fixtures/mock-setup.helper';
import {
  createMockAdminUser,
  createMockContributorUser,
  createMockViewerUser,
  authHeader,
} from '../helpers/auth-mock.helper';

describe('Admin auth status (integration)', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
  });

  it('returns 401 without auth', async () => {
    await request(context.app.getHttpServer()).get('/api/admin/auth-status').expect(401);
  });

  it('returns 403 for a viewer without system_settings:read', async () => {
    const viewer = await createMockViewerUser(context);
    await request(context.app.getHttpServer())
      .get('/api/admin/auth-status')
      .set(authHeader(viewer.accessToken))
      .expect(403);
  });

  it('returns 403 for a contributor without system_settings:read', async () => {
    const contributor = await createMockContributorUser(context);
    await request(context.app.getHttpServer())
      .get('/api/admin/auth-status')
      .set(authHeader(contributor.accessToken))
      .expect(403);
  });

  it('returns methods, counts and the first administrator for an admin', async () => {
    const admin = await createMockAdminUser(context);
    const prisma = context.prismaMock as any;
    prisma.user.count.mockImplementation(async (args?: any) => (args?.where ? 3 : 7));
    prisma.userCredential.count.mockImplementation(async (args?: any) => {
      if (args?.where?.lockedUntil) return 1;
      if (args?.where?.mustChange) return 2;
      if (args?.where?.user) return 3;
      return 4;
    });
    prisma.user.findFirst.mockResolvedValue(null);

    const response = await request(context.app.getHttpServer())
      .get('/api/admin/auth-status')
      .set(authHeader(admin.accessToken))
      .expect(200);

    const data = response.body.data;
    expect(Object.keys(data.methods).sort()).toEqual(['google', 'microsoft', 'password']);
    expect(data.methods.password).toEqual({
      enabled: expect.any(Boolean),
      setting: expect.any(Boolean),
      forced: expect.any(Boolean),
      canSwitch: expect.any(Boolean),
    });
    expect(data.methods.google.variable).toBe('GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET');
    expect(data.methods.microsoft.variable).toBe('MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET');
    expect(data.users).toEqual({ total: 7, withPassword: 4, withSso: 3, locked: 1, mustChange: 2, passwordOnly: 3 });
    expect(data.initialAdmin).toEqual({
      email: data.initialAdmin.email === null ? null : expect.any(String),
      method: expect.stringMatching(/^(sso|password)$/),
      state: expect.stringMatching(/^(not_created|temporary_password|set_up)$/),
    });
    expect(JSON.stringify(response.body)).not.toMatch(/passwordHash/);
  });
});
