import request from 'supertest';
import {
  TestContext,
  createTestApp,
  closeTestApp,
} from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import {
  createMockContributorUser,
  createMockViewerUser,
  authHeader,
} from './helpers/auth-mock.helper';
import { createMockConnection } from './fixtures/test-data.factory';
import { randomBytes } from 'crypto';
import { NoWarehouseError, UnityCatalogRequiredError } from '../src/connections/drivers/warehouse-error';
import { DiscoveryService } from '../src/discovery/discovery.service';

describe('Discovery (Integration)', () => {
  let context: TestContext;

  beforeAll(async () => {
    // Set encryption key for tests
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
  });

  // ==========================================================================
  // GET /api/connections/:id/databases
  // ==========================================================================

  describe('GET /api/connections/:id/databases', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .get('/api/connections/123e4567-e89b-12d3-a456-426614174001/databases')
        .expect(401);
    });

    it('should return 403 for user without connections:read permission', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .get('/api/connections/123e4567-e89b-12d3-a456-426614174001/databases')
        .set(authHeader(viewer.accessToken))
        .expect(403);
    });

    it('should return 404 for non-existent connection', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.dataConnection.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .get('/api/connections/123e4567-e89b-12d3-a456-426614174999/databases')
        .set(authHeader(contributor.accessToken))
        .expect(404);
    });


    it('should pass auth/RBAC checks and attempt database connection', async () => {
      const contributor = await createMockContributorUser(context);

      const mockConnection = createMockConnection({
        id: '123e4567-e89b-12d3-a456-426614174001',
        name: 'Test DB',
        createdByUserId: contributor.id,
        encryptedCredential: null, // No password for discovery tests
      });

      context.prismaMock.dataConnection.findUnique.mockResolvedValue(
        mockConnection,
      );

      const response = await request(context.app.getHttpServer())
        .get('/api/connections/123e4567-e89b-12d3-a456-426614174001/databases')
        .set(authHeader(contributor.accessToken));

      // Note: This test validates the API layer (auth/RBAC/ownership)
      // Without a real database, the driver connection will fail with 503
      // In production with valid credentials, this would return 200
      expect([200, 503]).toContain(response.status);
    });
  });

  // ==========================================================================
  // GET /api/connections/:id/databases/:database/schemas
  // ==========================================================================

  describe('GET /api/connections/:id/databases/:database/schemas', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .get(
          '/api/connections/123e4567-e89b-12d3-a456-426614174001/databases/testdb/schemas',
        )
        .expect(401);
    });

    it('should return 403 for user without connections:read permission', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .get(
          '/api/connections/123e4567-e89b-12d3-a456-426614174001/databases/testdb/schemas',
        )
        .set(authHeader(viewer.accessToken))
        .expect(403);
    });

    it('should return 404 for non-existent connection', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.dataConnection.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .get(
          '/api/connections/123e4567-e89b-12d3-a456-426614174999/databases/testdb/schemas',
        )
        .set(authHeader(contributor.accessToken))
        .expect(404);
    });

    it('should pass auth/RBAC checks and attempt database connection', async () => {
      const contributor = await createMockContributorUser(context);

      const mockConnection = createMockConnection({
        id: '123e4567-e89b-12d3-a456-426614174001',
        name: 'Test DB',
        createdByUserId: contributor.id,
        encryptedCredential: null, // No password for discovery tests
      });

      context.prismaMock.dataConnection.findUnique.mockResolvedValue(
        mockConnection,
      );

      const response = await request(context.app.getHttpServer())
        .get(
          '/api/connections/123e4567-e89b-12d3-a456-426614174001/databases/testdb/schemas',
        )
        .set(authHeader(contributor.accessToken));

      // Note: This test validates the API layer (auth/RBAC/ownership)
      // Without a real database, the driver connection will fail with 503
      expect([200, 503]).toContain(response.status);
    });
  });

  // ==========================================================================
  // GET /api/connections/:id/databases/:database/schemas/:schema/tables
  // ==========================================================================

  describe('GET /api/connections/:id/databases/:database/schemas/:schema/tables', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .get(
          '/api/connections/123e4567-e89b-12d3-a456-426614174001/databases/testdb/schemas/public/tables',
        )
        .expect(401);
    });

    it('should return 403 for user without connections:read permission', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .get(
          '/api/connections/123e4567-e89b-12d3-a456-426614174001/databases/testdb/schemas/public/tables',
        )
        .set(authHeader(viewer.accessToken))
        .expect(403);
    });

    it('should return 404 for non-existent connection', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.dataConnection.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .get(
          '/api/connections/123e4567-e89b-12d3-a456-426614174999/databases/testdb/schemas/public/tables',
        )
        .set(authHeader(contributor.accessToken))
        .expect(404);
    });

    it('should reach endpoint with valid auth and connection', async () => {
      const contributor = await createMockContributorUser(context);

      const mockConnection = createMockConnection({
        id: '123e4567-e89b-12d3-a456-426614174001',
        name: 'Test DB',
        createdByUserId: contributor.id,
        encryptedCredential: null, // No password for discovery tests
      });

      context.prismaMock.dataConnection.findUnique.mockResolvedValue(
        mockConnection,
      );

      const response = await request(context.app.getHttpServer())
        .get(
          '/api/connections/123e4567-e89b-12d3-a456-426614174001/databases/testdb/schemas/public/tables',
        )
        .set(authHeader(contributor.accessToken));

      // Note: This test validates the API layer (auth/RBAC/ownership)
      // Without a real database, the driver connection will fail with 503
      expect([200, 503]).toContain(response.status);
    });
  });

  // ==========================================================================
  // GET /api/connections/:id/databases/:database/schemas/:schema/tables/:table/columns
  // ==========================================================================

  describe('GET /api/connections/:id/databases/:database/schemas/:schema/tables/:table/columns', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .get(
          '/api/connections/123e4567-e89b-12d3-a456-426614174001/databases/testdb/schemas/public/tables/users/columns',
        )
        .expect(401);
    });

    it('should return 403 for user without connections:read permission', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .get(
          '/api/connections/123e4567-e89b-12d3-a456-426614174001/databases/testdb/schemas/public/tables/users/columns',
        )
        .set(authHeader(viewer.accessToken))
        .expect(403);
    });

    it('should return 404 for non-existent connection', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.dataConnection.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .get(
          '/api/connections/123e4567-e89b-12d3-a456-426614174999/databases/testdb/schemas/public/tables/users/columns',
        )
        .set(authHeader(contributor.accessToken))
        .expect(404);
    });

    it('should reach endpoint with valid auth and connection', async () => {
      const contributor = await createMockContributorUser(context);

      const mockConnection = createMockConnection({
        id: '123e4567-e89b-12d3-a456-426614174001',
        name: 'Test DB',
        createdByUserId: contributor.id,
        encryptedCredential: null, // No password for discovery tests
      });

      context.prismaMock.dataConnection.findUnique.mockResolvedValue(
        mockConnection,
      );

      const response = await request(context.app.getHttpServer())
        .get(
          '/api/connections/123e4567-e89b-12d3-a456-426614174001/databases/testdb/schemas/public/tables/users/columns',
        )
        .set(authHeader(contributor.accessToken));

      // Note: This test validates the API layer (auth/RBAC/ownership)
      // Without a real database, the driver connection will fail with 503
      expect([200, 503]).toContain(response.status);
    });
  });


  // ==========================================================================
  // Invalid UUID Format
  // ==========================================================================

  it('answers 404 to a name that is none in a storage connection, before the store is asked (#1378)', async () => {
    const contributor = await createMockContributorUser(context);
    const id = '123e4567-e89b-12d3-a456-426614174001';
    context.prismaMock.dataConnection.findUnique.mockResolvedValue({
      ...createMockConnection({ id, name: 'Import: sales', createdByUserId: contributor.id, encryptedCredential: null }),
      dbType: 's3',
      options: { bucket: 'lake', pathPrefix: 'data-imports/i1/tables/r1', region: 'us-east-1' },
    } as any);
    const e = encodeURIComponent;
    const theirs = '../../../i2/tables/r2';
    for (const path of [
      '/other/schemas',
      `/${e('lake/data-imports/i2')}/schemas`,
      `/lake/schemas/${e(theirs)}/tables`,
      `/lake/schemas/${e(theirs)}/tables/orders/columns`,
      `/lake/schemas/_root/tables/${e(`${theirs}/orders`)}/columns`,
      `/${e('lake/data-imports/i2/tables/r2/orders.parquet?b=c')}/schemas/_root/tables/orders/columns`,
    ]) {
      const response = await request(context.app.getHttpServer()).get(`/api/connections/${id}/databases${path}`).set(authHeader(contributor.accessToken));
      expect({ path, status: response.status, message: response.body.message }).toEqual({ path, status: 404, message: expect.stringContaining('does not read that') });
    }
  });

  // SCE.10: Databricks discovery, not verified on a real workspace
  describe('Databricks', () => {
    const ID = '123e4567-e89b-12d3-a456-426614174001';
    const ROUTES = ['', '/c/schemas', '/c/schemas/s/tables', '/c/schemas/s/tables/t/columns'].map((tail) => `/api/connections/${ID}/databases${tail}`);
    const get = async (url: string) => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.dataConnection.findUnique.mockResolvedValue(
        createMockConnection({ id: ID, dbType: 'databricks', createdByUserId: contributor.id, encryptedCredential: null }),
      );
      return request(context.app.getHttpServer()).get(url).set(authHeader(contributor.accessToken));
    };

    afterEach(() => jest.restoreAllMocks());

    it('refuses every discovery route while it is switched off', async () => {
      for (const url of ROUTES) {
        const response = await get(url);
        expect([response.status, response.body.message]).toEqual([400, expect.stringContaining('not yet implemented for databricks')]);
      }
    });

    it.each([
      [new NoWarehouseError(), 503, 'CATALOG_UNAVAILABLE', 'no_warehouse'],
      [new UnityCatalogRequiredError(), 422, 'SOURCE_NOT_DISCOVERABLE', 'unity_catalog_required'],
    ])('answers %s from the driver with %d', async (error, status, code, reason) => {
      const discovery = context.module.get(DiscoveryService);
      for (const method of ['listDatabases', 'listSchemas', 'listTables', 'listColumns'] as const) {
        jest.spyOn(discovery, method).mockRejectedValue(error);
      }
      for (const url of ROUTES) {
        const response = await get(url);
        expect([response.status, response.body.code]).toEqual([status, code]);
        expect(JSON.stringify(response.body)).toContain(reason);
      }
    });
  });

  it('answers 404 to a name that is none in a storage connection, before the store is asked (#1378)', async () => {
    const contributor = await createMockContributorUser(context);
    const id = '123e4567-e89b-12d3-a456-426614174001';
    context.prismaMock.dataConnection.findUnique.mockResolvedValue({
      ...createMockConnection({ id, name: 'Import: sales', createdByUserId: contributor.id, encryptedCredential: null }),
      dbType: 's3',
      options: { bucket: 'lake', pathPrefix: 'data-imports/i1/tables/r1', region: 'us-east-1' },
    } as any);
    const e = encodeURIComponent;
    const theirs = '../../../i2/tables/r2';
    for (const path of [
      '/other/schemas',
      `/${e('lake/data-imports/i2')}/schemas`,
      `/lake/schemas/${e(theirs)}/tables`,
      `/lake/schemas/${e(theirs)}/tables/orders/columns`,
      `/lake/schemas/_root/tables/${e(`${theirs}/orders`)}/columns`,
      `/${e('lake/data-imports/i2/tables/r2/orders.parquet?b=c')}/schemas/_root/tables/orders/columns`,
    ]) {
      const response = await request(context.app.getHttpServer()).get(`/api/connections/${id}/databases${path}`).set(authHeader(contributor.accessToken));
      expect({ path, status: response.status, message: response.body.message }).toEqual({ path, status: 404, message: expect.stringContaining('does not read that') });
    }
  });

  describe('Invalid UUID Format', () => {
    it('should return 400 for invalid UUID format', async () => {
      const contributor = await createMockContributorUser(context);

      const response = await request(context.app.getHttpServer())
        .get('/api/connections/invalid-uuid/databases')
        .set(authHeader(contributor.accessToken));

      expect(response.status).toBe(400);
    });
  });
});
