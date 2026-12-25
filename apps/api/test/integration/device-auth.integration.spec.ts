import request from 'supertest';
import {
  TestContext,
  createTestApp,
  closeTestApp,
} from '../helpers/test-app.helper';
import { mockPrismaTransaction, resetPrismaMock } from '../mocks/prisma.mock';
import { setupBaseMocks } from '../fixtures/mock-setup.helper';
import {
  createMockTestUser,
  authHeader,
} from '../helpers/auth-mock.helper';
import { DeviceCodeStatus } from '@prisma/client';
import { createHash } from 'crypto';
import { AuthService } from '../../src/auth/auth.service';

describe('Device Auth Controller (Integration)', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
  });

  describe('POST /api/auth/device/code', () => {
    it('should generate device code successfully (public endpoint)', async () => {
      const mockDeviceCode = {
        id: 'device-code-1',
        deviceCode: 'hashed-device-code',
        userCode: 'ABCD-1234',
        userId: null,
        status: DeviceCodeStatus.pending,
        clientInfo: {},
        scopes: [],
        expiresAt: new Date(Date.now() + 15 * 60 * 1000),
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      context.prismaMock.deviceCode.create.mockResolvedValue(mockDeviceCode);

      const response = await request(context.app.getHttpServer())
        .post('/api/auth/device/code')
        .send({})
        .expect(200);

      expect(response.body.data).toHaveProperty('deviceCode');
      expect(response.body.data).toHaveProperty('userCode');
      expect(response.body.data).toHaveProperty('verificationUri');
      expect(response.body.data).toHaveProperty('verificationUriComplete');
      expect(response.body.data).toHaveProperty('expiresIn');
      expect(response.body.data).toHaveProperty('interval');
    });
  });

  describe('POST /api/auth/device/token', () => {
    it('should require deviceCode in request body', async () => {
      // Test validation - missing deviceCode should return 400
      await request(context.app.getHttpServer())
        .post('/api/auth/device/token')
        .send({})
        .expect(400);
    });
  });

  describe('GET /api/auth/device/activate', () => {
    it('should require authentication', async () => {
      await request(context.app.getHttpServer())
        .get('/api/auth/device/activate')
        .expect(401);
    });

    it('should return verification URI when authenticated', async () => {
      const user = await createMockTestUser(context);

      const response = await request(context.app.getHttpServer())
        .get('/api/auth/device/activate')
        .set(authHeader(user.accessToken))
        .expect(200);

      expect(response.body.data).toHaveProperty('verificationUri');
    });
  });

  describe('POST /api/auth/device/authorize', () => {
    it('should require authentication', async () => {
      await request(context.app.getHttpServer())
        .post('/api/auth/device/authorize')
        .send({ userCode: 'ABCD-1234', approve: true })
        .expect(401);
    });

    it('should validate request body format', async () => {
      const user = await createMockTestUser(context);

      // Missing fields
      await request(context.app.getHttpServer())
        .post('/api/auth/device/authorize')
        .set(authHeader(user.accessToken))
        .send({})
        .expect(400);

      // Invalid user code format
      await request(context.app.getHttpServer())
        .post('/api/auth/device/authorize')
        .set(authHeader(user.accessToken))
        .send({ userCode: 'invalid', approve: true })
        .expect(400);
    });
  });

  describe('GET /api/auth/device/sessions', () => {
    it('should require authentication', async () => {
      await request(context.app.getHttpServer())
        .get('/api/auth/device/sessions')
        .expect(401);
    });

    it('should return paginated sessions for authenticated user', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.deviceCode.findMany.mockResolvedValue([]);
      context.prismaMock.deviceCode.count.mockResolvedValue(0);

      const response = await request(context.app.getHttpServer())
        .get('/api/auth/device/sessions')
        .set(authHeader(user.accessToken))
        .expect(200);

      expect(response.body.data).toMatchObject({
        sessions: [],
        total: 0,
        page: 1,
        limit: 10,
      });
    });
  });

  describe('DELETE /api/auth/device/sessions/:id', () => {
    it('should require authentication', async () => {
      await request(context.app.getHttpServer())
        .delete('/api/auth/device/sessions/some-id')
        .expect(401);
    });

    it('should return 404 for non-existent session', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.deviceCode.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .delete('/api/auth/device/sessions/non-existent')
        .set(authHeader(user.accessToken))
        .expect(404);
    });
  });
});

describe('Device flow answers and revocation (Integration, #783)', () => {
  let context: TestContext;
  let seq = 0;
  /** A fresh code per poll: the service limits how often one code is polled. */
  const nextCode = () => `poll-code-${++seq}-${Date.now()}`;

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

  const poll = (deviceCode: string) =>
    request(context.app.getHttpServer()).post('/api/auth/device/token').send({ deviceCode });

  const record = (status: DeviceCodeStatus, extra: Record<string, unknown> = {}) => ({
    id: 'code-1',
    status,
    expiresAt: new Date(Date.now() + 600_000),
    user: null,
    ...extra,
  });

  it.each<[string, () => unknown]>([
    ['authorization_pending', () => record(DeviceCodeStatus.pending)],
    ['access_denied', () => record(DeviceCodeStatus.denied)],
    ['expired_token', () => record(DeviceCodeStatus.expired)],
    ['expired_token', () => record(DeviceCodeStatus.pending, { expiresAt: new Date(Date.now() - 1000) })],
    ['invalid_grant', () => null],
  ])('answers 400 with exactly the RFC 8628 body for %s', async (error, make) => {
    context.prismaMock.deviceCode.findUnique.mockResolvedValue(make());

    const res = await poll(nextCode()).expect(400);

    expect(Object.keys(res.body).sort()).toEqual(['error', 'error_description']);
    expect(res.body.error).toBe(error);
    expect(typeof res.body.error_description).toBe('string');
  });

  it('answers slow_down, unwrapped, to a second poll made at once', async () => {
    context.prismaMock.deviceCode.findUnique.mockResolvedValue(record(DeviceCodeStatus.pending));
    const code = nextCode();
    await poll(code).expect(400);

    const res = await poll(code).expect(400);

    expect(Object.keys(res.body).sort()).toEqual(['error', 'error_description']);
    expect(res.body.error).toBe('slow_down');
  });

  it('keeps the usual envelope on success', async () => {
    const user = await createMockTestUser(context);
    const found = await context.prismaMock.user.findUnique({ where: { id: user.id } });
    context.prismaMock.deviceCode.findUnique.mockResolvedValue(
      record(DeviceCodeStatus.approved, { user: found, userId: user.id }),
    );

    const res = await poll(nextCode()).expect(200);

    expect(res.body.data).toMatchObject({ tokenType: 'Bearer', expiresIn: expect.any(Number) });
    expect(res.body.data.accessToken).toBeTruthy();
    expect(res.body.data.refreshToken).toBeTruthy();
  });

  it('keeps the standard validation error for a missing deviceCode', async () => {
    const res = await request(context.app.getHttpServer()).post('/api/auth/device/token').send({}).expect(400);

    expect(res.body).not.toHaveProperty('error_description');
    expect(res.body).toMatchObject({ statusCode: 400, code: expect.any(String), message: expect.any(String) });
  });

  it('after a revoke, the device cannot refresh and the web session still can', async () => {
    const user = await createMockTestUser(context);
    const found = await context.prismaMock.user.findUnique({ where: { id: user.id } });

    // A device code and the refresh tokens, held in memory behind the mock.
    const device: any = {
      id: '11111111-1111-4111-8111-111111111111',
      deviceCode: createHash('sha256').update('the-device-code').digest('hex'),
      status: DeviceCodeStatus.approved,
      userId: user.id,
      expiresAt: new Date(Date.now() + 600_000),
    };
    const tokens: any[] = [];
    const prisma = context.prismaMock;
    prisma.deviceCode.findUnique.mockImplementation(async ({ where }: any) =>
      where.id === device.id || where.deviceCode === device.deviceCode ? { ...device, user: found } : null,
    );
    prisma.deviceCode.update.mockImplementation(async ({ data }: any) => Object.assign(device, data));
    prisma.refreshToken.create.mockImplementation(async ({ data }: any) => {
      const row = { id: `rt-${tokens.length + 1}`, revokedAt: null, createdAt: new Date(), deviceCodeId: null, ...data };
      tokens.push(row);
      return row;
    });
    prisma.refreshToken.findUnique.mockImplementation(async ({ where }: any) => {
      const row = tokens.find((t) => t.tokenHash === where.tokenHash);
      if (!row) return null;
      return { ...row, user: found, deviceCode: row.deviceCodeId ? { status: device.status } : null };
    });
    prisma.refreshToken.update.mockImplementation(async ({ where, data }: any) =>
      Object.assign(tokens.find((t) => t.id === where.id), data),
    );
    prisma.refreshToken.updateMany.mockImplementation(async ({ where, data }: any) => {
      const hit = tokens.filter(
        (t) =>
          t.revokedAt === null &&
          t.userId === where.userId &&
          (where.deviceCodeId === undefined || t.deviceCodeId === where.deviceCodeId),
      );
      hit.forEach((t) => Object.assign(t, data));
      return { count: hit.length };
    });
    mockPrismaTransaction();

    const refresh = (token: string) =>
      request(context.app.getHttpServer()).post('/api/auth/refresh').set('Cookie', `refresh_token=${token}`);
    const rotated = (res: request.Response) =>
      /refresh_token=([^;]+)/.exec(String(res.headers['set-cookie']))![1];

    const web = await context.module.get(AuthService).generateFullTokens(found);
    const issued = await poll('the-device-code').expect(200);
    const deviceToken = rotated(await refresh(issued.body.data.refreshToken).expect(200));
    expect(tokens.filter((t) => t.deviceCodeId === device.id)).toHaveLength(2);

    await request(context.app.getHttpServer())
      .delete(`/api/auth/device/sessions/${device.id}`)
      .set(authHeader(user.accessToken))
      .expect(200);

    await refresh(deviceToken).expect(401);
    await refresh(deviceToken).expect(401);
    await refresh(web.refreshToken!).expect(200);
    expect(prisma.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'auth.device_session_revoked',
        meta: { deviceCodeId: device.id, revokedTokens: 1 },
      }),
    });
  });
});

