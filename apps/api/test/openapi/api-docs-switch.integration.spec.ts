import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { DEFAULT_SYSTEM_SETTINGS } from '../../src/common/types/settings.types';
import { ApiDocsService } from '../../src/openapi/api-docs.service';
import { REFERENCE_ASSETS } from '../../src/openapi/reference-page';
import { setupApiDocs } from '../../src/openapi/setup-api-docs';
import { setupBaseMocks } from '../fixtures/mock-setup.helper';
import { authHeader, createMockAdminUser, createMockViewerUser } from '../helpers/auth-mock.helper';
import { closeTestApp, createTestApp, type TestContext } from '../helpers/test-app.helper';
import { resetPrismaMock } from '../mocks/prisma.mock';

/** What must be served while on, by address, with the content type it is served as. */
const SERVED: [string, RegExp][] = [
  ['/api/docs', /text\/html/],
  ['/api/docs/', /text\/html/],
  ['/api/docs?x=1', /text\/html/],
  [REFERENCE_ASSETS.bundle, /javascript/],
  [REFERENCE_ASSETS.init, /javascript/],
  [REFERENCE_ASSETS.styles, /text\/css/],
  ['/api/openapi.json', /application\/json/],
  ['/api/docs-yaml', /text\/yaml/],
  // Encoded spellings the router decodes
  ['/api/%64ocs', /text\/html/],
  [REFERENCE_ASSETS.styles.replace('docs', 'd%6Fcs'), /text\/css/],
  ['/%61pi/openapi%2Ejson', /application\/json/],
];

const STYLES = REFERENCE_ASSETS.styles.replace('/api/docs', '');
/** Addresses that may or may not exist while on, and must be 404 while off. */
const VARIANTS = [
  '/api/docs-json', '/api/openapi.yaml', '/api/openapi.json/', '/api/docs-yaml/',
  '//api/docs', '/api//docs', '/api/docs//', `/api/docs/${STYLES}`, '/api//openapi.json',
  '/api/./docs', '/api/x/../docs', '/api/docs/../openapi.json', `/api/docs/%2e%2e/docs${STYLES}`,
  `/api/docs%2F${STYLES.slice(1)}`, '/api%2Fdocs', '/API/docs', '/api/docs;x', '/api/docs#x', '/api/%2564ocs',
];

describe('API reference switch (#808)', () => {
  let context: TestContext;
  let service: ApiDocsService;
  let stored: Record<string, unknown>;
  const routes: { method: string; url: string }[] = [];

  beforeAll(async () => {
    context = await createTestApp({
      configure: (app) => {
        app.getHttpAdapter().getInstance().addHook('onRoute', (route) => {
          for (const method of [route.method].flat()) routes.push({ method, url: route.url });
        });
        // The function main.ts calls
        setupApiDocs(app);
      },
    });
    await context.app.listen(0, '127.0.0.1');
    service = context.app.get(ApiDocsService, { strict: false });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    store({});
    context.prismaMock.auditEvent.create.mockResolvedValue({} as any);
    const write = async (value: Record<string, unknown>) => {
      stored = value;
      return row();
    };
    context.prismaMock.systemSettings.findUnique.mockImplementation(async () => row());
    context.prismaMock.systemSettings.update.mockImplementation(({ data }: any) => write(data.value));
    context.prismaMock.systemSettings.upsert.mockImplementation(({ update }: any) => write(update.value));
    service.invalidate();
  });

  function row() {
    return {
      id: 'settings-1', key: 'global', value: stored, version: 1,
      updatedAt: new Date(), updatedByUserId: null, updatedByUser: null,
    };
  }

  function store(block: Record<string, unknown>) {
    stored = { ...DEFAULT_SYSTEM_SETTINGS, ...block };
  }

  /** The path goes on the wire as written; other clients normalize it. */
  function send(path: string, method = 'GET') {
    const { port } = context.app.getHttpServer().address() as AddressInfo;
    return new Promise<{ status: number; type: string; body: string }>((resolve, reject) => {
      http
        .request({ host: '127.0.0.1', port, path, method, agent: false }, (res) => {
          let body = '';
          res.on('data', (chunk) => (body += chunk));
          res.on('end', () => resolve({ status: res.statusCode!, type: String(res.headers['content-type']), body }));
        })
        .on('error', reject)
        .end();
    });
  }

  async function expectNotFound(path: string) {
    const res = await send(path);
    expect([path, res.status]).toEqual([path, 404]);
    return res;
  }

  describe('on (the default)', () => {
    it.each(SERVED)('serves %s', async (path, type) => {
      const get = await send(path);
      expect(get.status).toBe(200);
      expect(get.type).toMatch(type);
      expect((await send(path, 'HEAD')).status).toBe(200);
    });

    it.each(['/api/docs/swagger-ui.css', '/api/docs/swagger-ui-init.js', '/api/docs/assets/', '/api/docs/assets/vendor.json'])(
      'serves nothing else under the page: %s',
      async (path) => {
        await expectNotFound(path);
      },
    );
  });

  describe('off', () => {
    beforeEach(() => {
      store({ apiDocs: { enabled: false } });
      service.invalidate();
    });

    it.each(SERVED.map(([path]) => path))('answers 404 in the normal error shape for %s', async (path) => {
      const res = await expectNotFound(path);
      expect(JSON.parse(res.body)).toEqual({
        statusCode: 404,
        code: 'NOT_FOUND',
        message: `Cannot GET ${path}`,
        timestamp: expect.any(String),
        path,
      });
      expect((await send(path, 'HEAD')).status).toBe(404);
    });

    it('answers exactly as an address that does not exist', async () => {
      const shape = (body: string, path: string) =>
        body.split(path).join('PATH').replace(/"timestamp":"[^"]+"/, '');
      const docs = await expectNotFound('/api/docs');
      const unknown = await expectNotFound('/api/no-such-address');
      expect(shape(docs.body, '/api/docs')).toBe(shape(unknown.body, '/api/no-such-address'));
      expect(docs.type).toBe(unknown.type);
    });

    it.each(VARIANTS)('serves nothing at %s', async (path) => {
      const res = await send(path);
      expect(res.status).toBeGreaterThanOrEqual(400);
      // An error body, never the page, an asset or the document
      expect(res.type).toMatch(/application\/json/);
      expect(JSON.parse(res.body)).toEqual(expect.objectContaining({ statusCode: res.status, message: expect.any(String) }));
    });

    it('covers every route the setup registered', async () => {
      const documented = routes.filter((r) => /docs|openapi/i.test(r.url) && r.url !== '/api/api-docs/status');
      expect(documented.map((r) => r.url)).toEqual(
        expect.arrayContaining([
          '/api/docs', '/api/docs/', ...Object.values(REFERENCE_ASSETS), '/api/openapi.json', '/api/docs-yaml',
        ]),
      );
      for (const { method, url } of documented) {
        const res = await send(url, method);
        expect([method, url, res.status]).toEqual([method, url, 404]);
      }
    });

    it('leaves the rest of the API alone', async () => {
      expect((await send('/api/health/live')).status).toBe(200);
    });
  });

  it('answers 404 when the setting cannot be read, then recovers', async () => {
    context.prismaMock.systemSettings.findUnique.mockRejectedValue(new Error('db down'));
    for (const path of ['/api/docs', REFERENCE_ASSETS.bundle, '/api/openapi.json']) {
      expect((await expectNotFound(path)).body).not.toContain('db down');
    }
    context.prismaMock.systemSettings.findUnique.mockImplementation(async () => row());
    expect((await send('/api/docs')).status).toBe(200);
  });

  it('an administrator switches it without a restart, and the change is audited', async () => {
    const admin = await createMockAdminUser(context);
    const patch = (enabled: boolean) =>
      request(context.app.getHttpServer())
        .patch('/api/system-settings')
        .set(authHeader(admin.accessToken))
        .send({ apiDocs: { enabled } })
        .expect(200);

    expect((await send('/api/docs')).status).toBe(200);

    expect((await patch(false)).body.data.apiDocs).toEqual({ enabled: false });
    expect(context.prismaMock.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: admin.id,
        action: 'system_settings:patch',
        meta: expect.objectContaining({ changes: { apiDocs: { enabled: false } } }),
      }),
    });
    await expectNotFound('/api/docs');
    await expectNotFound('/api/openapi.json');

    await patch(true);
    expect((await send('/api/docs')).status).toBe(200);
  });

  it('PUT switches it at once too, and a PATCH of another block keeps it', async () => {
    const admin = await createMockAdminUser(context);
    expect((await send('/api/docs')).status).toBe(200);
    await request(context.app.getHttpServer())
      .put('/api/system-settings')
      .set(authHeader(admin.accessToken))
      .send({ ...DEFAULT_SYSTEM_SETTINGS, apiDocs: { enabled: false } })
      .expect(200);
    await expectNotFound('/api/docs');

    const res = await request(context.app.getHttpServer())
      .patch('/api/system-settings')
      .set(authHeader(admin.accessToken))
      .send({ ui: { allowUserThemeOverride: false } })
      .expect(200);
    expect(res.body.data.apiDocs).toEqual({ enabled: false });
    await expectNotFound('/api/docs');
  });

  it('changing it needs system_settings:write', async () => {
    const viewer = await createMockViewerUser(context);
    await request(context.app.getHttpServer())
      .patch('/api/system-settings')
      .set(authHeader(viewer.accessToken))
      .send({ apiDocs: { enabled: false } })
      .expect(403);
  });

  it('rejects a value that is not a boolean', async () => {
    const admin = await createMockAdminUser(context);
    await request(context.app.getHttpServer())
      .patch('/api/system-settings')
      .set(authHeader(admin.accessToken))
      .send({ apiDocs: { enabled: 'no' } })
      .expect(400);
  });

  describe('GET /api/api-docs/status', () => {
    it.each([true, false])('tells any signed-in user that enabled is %s', async (enabled) => {
      store({ apiDocs: { enabled } });
      const viewer = await createMockViewerUser(context);
      const res = await request(context.app.getHttpServer())
        .get('/api/api-docs/status')
        .set(authHeader(viewer.accessToken))
        .expect(200);
      expect(res.body).toEqual({ data: { enabled }, meta: { timestamp: expect.any(String) } });
    });

    it('needs a signed-in user', async () => {
      await request(context.app.getHttpServer()).get('/api/api-docs/status').expect(401);
    });
  });
});
