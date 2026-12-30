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
  createMockViewerUser,
  authHeader,
} from '../helpers/auth-mock.helper';
import {
  DEFAULT_SYSTEM_SETTINGS,
} from '../../src/common/types/settings.types';

describe('System Settings Integration', () => {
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

  describe('GET /api/system-settings', () => {
    it('should return 401 without auth', async () => {
      await request(context.app.getHttpServer())
        .get('/api/system-settings')
        .expect(401);
    });

    it('should return 403 for users without system_settings:read permission', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .get('/api/system-settings')
        .set(authHeader(viewer.accessToken))
        .expect(403);
    });

    it('should return settings for admin', async () => {
      const admin = await createMockAdminUser(context);

      const response = await request(context.app.getHttpServer())
        .get('/api/system-settings')
        .set(authHeader(admin.accessToken))
        .expect(200);

      expect(response.body.data).toMatchObject({
        ui: DEFAULT_SYSTEM_SETTINGS.ui,
        features: DEFAULT_SYSTEM_SETTINGS.features,
        version: expect.any(Number),
      });
      expect(response.body.data.updatedAt).toBeDefined();
    });

    // Note: ETag header not currently implemented in controller
  });

  describe('PATCH /api/system-settings', () => {
    beforeEach(() => {
      context.prismaMock.systemSettings.findUnique.mockResolvedValue({
        id: 'settings-1',
        key: 'global',
        value: DEFAULT_SYSTEM_SETTINGS as any,
        version: 1,
        updatedAt: new Date(),
        updatedByUserId: null,
        updatedByUser: null,
      });
    });

    it('should return 401 without auth', async () => {
      await request(context.app.getHttpServer())
        .patch('/api/system-settings')
        .send({ ui: { allowUserThemeOverride: false } })
        .expect(401);
    });

    it('should return 403 for users without system_settings:write permission', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .patch('/api/system-settings')
        .set(authHeader(viewer.accessToken))
        .send({ ui: { allowUserThemeOverride: false } })
        .expect(403);
    });

    it('should merge settings for admin', async () => {
      const admin = await createMockAdminUser(context);

      const partialUpdate = { ui: { allowUserThemeOverride: false } };

      context.prismaMock.systemSettings.update.mockResolvedValue({
        id: 'settings-1',
        key: 'global',
        value: {
          ui: { allowUserThemeOverride: false },
          features: DEFAULT_SYSTEM_SETTINGS.features,
        } as any,
        version: 2,
        updatedAt: new Date(),
        updatedByUserId: admin.id,
        updatedByUser: { id: admin.id, email: admin.email },
      });

      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .patch('/api/system-settings')
        .set(authHeader(admin.accessToken))
        .send(partialUpdate)
        .expect(200);

      expect(response.body.data.ui.allowUserThemeOverride).toBe(false);
      expect(response.body.data.features).toEqual(DEFAULT_SYSTEM_SETTINGS.features);
      expect(response.body.data.version).toBe(2);
    });

    it('should return 412 when If-Match does not match ETag', async () => {
      const admin = await createMockAdminUser(context);

      const partialUpdate = { ui: { allowUserThemeOverride: false } };

      // Current version is 1, but If-Match header expects version 2
      const response = await request(context.app.getHttpServer())
        .patch('/api/system-settings')
        .set(authHeader(admin.accessToken))
        .set('If-Match', '2')
        .send(partialUpdate)
        .expect(409); // ConflictException returns 409

      expect(response.body.message).toContain('version mismatch');
    });

    it('should succeed when If-Match matches current version', async () => {
      const admin = await createMockAdminUser(context);

      const partialUpdate = { ui: { allowUserThemeOverride: false } };

      context.prismaMock.systemSettings.update.mockResolvedValue({
        id: 'settings-1',
        key: 'global',
        value: {
          ui: { allowUserThemeOverride: false },
          features: DEFAULT_SYSTEM_SETTINGS.features,
        } as any,
        version: 2,
        updatedAt: new Date(),
        updatedByUserId: admin.id,
        updatedByUser: { id: admin.id, email: admin.email },
      });

      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      // Current version is 1, If-Match header expects version 1
      const response = await request(context.app.getHttpServer())
        .patch('/api/system-settings')
        .set(authHeader(admin.accessToken))
        .set('If-Match', '1')
        .send(partialUpdate)
        .expect(200);

      expect(response.body.data.version).toBe(2);
    });

    it('should work without If-Match header', async () => {
      const admin = await createMockAdminUser(context);

      const partialUpdate = { ui: { allowUserThemeOverride: false } };

      context.prismaMock.systemSettings.update.mockResolvedValue({
        id: 'settings-1',
        key: 'global',
        value: {
          ui: { allowUserThemeOverride: false },
          features: DEFAULT_SYSTEM_SETTINGS.features,
        } as any,
        version: 2,
        updatedAt: new Date(),
        updatedByUserId: admin.id,
        updatedByUser: { id: admin.id, email: admin.email },
      });

      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .patch('/api/system-settings')
        .set(authHeader(admin.accessToken))
        .send(partialUpdate)
        .expect(200);

      expect(response.body.data.version).toBe(2);
    });

    it('should handle features object updates', async () => {
      const admin = await createMockAdminUser(context);

      const partialUpdate = { features: { betaFeature: true } };

      context.prismaMock.systemSettings.update.mockResolvedValue({
        id: 'settings-1',
        key: 'global',
        value: {
          ui: DEFAULT_SYSTEM_SETTINGS.ui,
          features: { betaFeature: true },
        } as any,
        version: 2,
        updatedAt: new Date(),
        updatedByUserId: admin.id,
        updatedByUser: { id: admin.id, email: admin.email },
      });

      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .patch('/api/system-settings')
        .set(authHeader(admin.accessToken))
        .send(partialUpdate)
        .expect(200);

      expect(response.body.data.features).toEqual({ betaFeature: true });
    });

    it('should return 400 with invalid partial update', async () => {
      const admin = await createMockAdminUser(context);

      const invalidUpdate = { ui: { allowUserThemeOverride: 'invalid' } };

      await request(context.app.getHttpServer())
        .patch('/api/system-settings')
        .set(authHeader(admin.accessToken))
        .send(invalidUpdate)
        .expect(400);
    });

    it('should deep merge agentConfigs', async () => {
      const admin = await createMockAdminUser(context);

      const partialUpdate = {
        agentConfigs: {
          dataAgent: {
            openai: {
              model: 'o1',
              reasoningLevel: 'high',
            },
          },
        },
      };

      context.prismaMock.systemSettings.update.mockResolvedValue({
        id: 'settings-1',
        key: 'global',
        value: {
          ui: DEFAULT_SYSTEM_SETTINGS.ui,
          features: DEFAULT_SYSTEM_SETTINGS.features,
          agentConfigs: {
            dataAgent: {
              openai: {
                model: 'o1',
                reasoningLevel: 'high',
              },
            },
          },
        } as any,
        version: 2,
        updatedAt: new Date(),
        updatedByUserId: admin.id,
        updatedByUser: { id: admin.id, email: admin.email },
      });

      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .patch('/api/system-settings')
        .set(authHeader(admin.accessToken))
        .send(partialUpdate)
        .expect(200);

      expect(response.body.data.agentConfigs).toEqual({
        dataAgent: {
          openai: {
            model: 'o1',
            reasoningLevel: 'high',
          },
        },
      });
    });

    it('should store per-phase model and effort and replace phases as a whole (DA2.9)', async () => {
      const admin = await createMockAdminUser(context);

      context.prismaMock.systemSettings.findUnique.mockResolvedValue({
        id: 'settings-1',
        key: 'global',
        value: {
          ...DEFAULT_SYSTEM_SETTINGS,
          agentConfigs: {
            dataAgent: {
              openai: {
                model: 'gpt-5.2',
                reasoningLevel: 'medium',
                phases: { explainer: { reasoningLevel: 'low' } },
              },
            },
          },
        } as any,
        version: 1,
        updatedAt: new Date(),
        updatedByUserId: null,
        updatedByUser: null,
      });
      context.prismaMock.systemSettings.update.mockImplementation((async (args: any) => ({
        id: 'settings-1',
        key: 'global',
        value: args.data.value,
        version: 2,
        updatedAt: new Date(),
        updatedByUserId: admin.id,
        updatedByUser: { id: admin.id, email: admin.email },
      })) as any);
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .patch('/api/system-settings')
        .set(authHeader(admin.accessToken))
        .send({
          agentConfigs: {
            dataAgent: {
              openai: {
                phases: {
                  sql: { model: 'gpt-5.5', reasoningLevel: 'high' },
                  router: { reasoningLevel: 'none', temperature: 0 },
                },
              },
            },
          },
        })
        .expect(200);

      expect(response.body.data.agentConfigs.dataAgent.openai).toEqual({
        model: 'gpt-5.2',
        reasoningLevel: 'medium',
        phases: {
          sql: { model: 'gpt-5.5', reasoningLevel: 'high' },
          router: { reasoningLevel: 'none', temperature: 0 },
        },
      });
    });

    it('should reset phases to defaults with an empty phases object (DA2.9)', async () => {
      const admin = await createMockAdminUser(context);

      context.prismaMock.systemSettings.update.mockImplementation((async (args: any) => ({
        id: 'settings-1',
        key: 'global',
        value: args.data.value,
        version: 2,
        updatedAt: new Date(),
        updatedByUserId: admin.id,
        updatedByUser: { id: admin.id, email: admin.email },
      })) as any);
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .patch('/api/system-settings')
        .set(authHeader(admin.accessToken))
        .send({ agentConfigs: { dataAgent: { openai: { phases: {} } } } })
        .expect(200);

      expect(response.body.data.agentConfigs.dataAgent.openai.phases).toEqual({});
    });

    it('should reject an invalid phase temperature (DA2.9)', async () => {
      const admin = await createMockAdminUser(context);

      await request(context.app.getHttpServer())
        .patch('/api/system-settings')
        .set(authHeader(admin.accessToken))
        .send({ agentConfigs: { dataAgent: { openai: { phases: { sql: { temperature: 5 } } } } } })
        .expect(400);
    });

    it('should return agentConfigs in GET response', async () => {
      const admin = await createMockAdminUser(context);

      context.prismaMock.systemSettings.findUnique.mockResolvedValue({
        id: 'settings-1',
        key: 'global',
        value: {
          ...DEFAULT_SYSTEM_SETTINGS,
          agentConfigs: {
            dataAgent: {
              anthropic: {
                model: 'claude-opus-4-6',
                reasoningLevel: 'adaptive',
              },
            },
          },
        } as any,
        version: 1,
        updatedAt: new Date(),
        updatedByUserId: null,
        updatedByUser: null,
      });

      const response = await request(context.app.getHttpServer())
        .get('/api/system-settings')
        .set(authHeader(admin.accessToken))
        .expect(200);

      expect(response.body.data.agentConfigs).toEqual({
        dataAgent: {
          anthropic: {
            model: 'claude-opus-4-6',
            reasoningLevel: 'adaptive',
          },
        },
      });
    });
  });
  describe('the shares of a semantic model context (SCE.5, #1339)', () => {
    const MESSAGE = 'semanticModel.context.callShare must not be smaller than semanticModel.context.wholeShare';
    const row = (semanticModel: unknown) => ({
      id: 'settings-1',
      key: 'global',
      value: { ...DEFAULT_SYSTEM_SETTINGS, semanticModel } as any,
      version: 1,
      updatedAt: new Date(),
      updatedByUserId: null,
      updatedByUser: null,
    });
    const stored = (share: Record<string, number>) => context.prismaMock.systemSettings.findUnique.mockResolvedValue(row({ context: share }) as any);
    const send = async (method: 'put' | 'patch', body: object) => {
      const admin = await createMockAdminUser(context);
      return request(context.app.getHttpServer())[method]('/api/system-settings').set(authHeader(admin.accessToken)).send(body);
    };
    const written = () => [context.prismaMock.systemSettings.update, context.prismaMock.systemSettings.upsert].flatMap((f: any) => f.mock.calls);

    it.each<[string, Record<string, number>, Record<string, number>]>([
      ['callShare under the stored wholeShare', { wholeShare: 0.5, callShare: 0.6 }, { callShare: 0.4 }],
      ['wholeShare over the stored callShare', { wholeShare: 0.25, callShare: 0.4 }, { wholeShare: 0.5 }],
      ['both, in the wrong order', { wholeShare: 0.25, callShare: 0.4 }, { wholeShare: 0.6, callShare: 0.5 }],
    ])('PATCH refuses %s with 400, and writes nothing', async (_case, before, patch) => {
      stored(before);
      const res = await send('patch', { semanticModel: { context: patch } });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain(MESSAGE);
      expect(written()).toHaveLength(0);
    });

    it('PATCH takes one share that agrees with the stored other one', async () => {
      stored({ wholeShare: 0.5, callShare: 0.6 });
      (context.prismaMock.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => ({ ...row({}), value: data.value }));
      const res = await send('patch', { semanticModel: { context: { callShare: 0.5 } } });
      expect(res.status).toBe(200);
      expect(res.body.data.semanticModel.context).toMatchObject({ wholeShare: 0.5, callShare: 0.5 });
    });

    // PUT replaces the block: the share that is not sent is the default, not the stored one
    it('PUT refuses a callShare under the default wholeShare, whatever is stored', async () => {
      stored({ wholeShare: 0.1, callShare: 0.2 });
      const res = await send('put', { ...DEFAULT_SYSTEM_SETTINGS, semanticModel: { context: { callShare: 0.2 } } });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain(MESSAGE);
      expect(written()).toHaveLength(0);
    });
  });

  describe('mcp block (epic #92)', () => {
    const MCP_DEFAULTS = {
      enabled: true,
      allowDynamicRegistration: true,
      acceptClientMetadataDocuments: true,
      redirectHostAllowlist: [],
      sessionIdleMinutes: 30,
      askQuestionTimeoutSeconds: 120,
    };

    beforeEach(() => {
      context.prismaMock.systemSettings.findUnique.mockResolvedValue({
        id: 'settings-1',
        key: 'global',
        value: DEFAULT_SYSTEM_SETTINGS as any,
        version: 1,
        updatedAt: new Date(),
        updatedByUserId: null,
        updatedByUser: null,
      });
      context.prismaMock.systemSettings.update.mockImplementation(async ({ data }: any) => ({
        id: 'settings-1',
        key: 'global',
        value: data.value,
        version: 2,
        updatedAt: new Date(),
        updatedByUserId: null,
        updatedByUser: null,
      }));
    });

    it('GET returns the mcp block with defaults when none is stored', async () => {
      const admin = await createMockAdminUser(context);
      const res = await request(context.app.getHttpServer())
        .get('/api/system-settings')
        .set(authHeader(admin.accessToken))
        .expect(200);
      expect(res.body.data.mcp).toEqual(MCP_DEFAULTS);
    });

    it('PATCH stores a partial mcp block merged over the defaults', async () => {
      const admin = await createMockAdminUser(context);
      const res = await request(context.app.getHttpServer())
        .patch('/api/system-settings')
        .set(authHeader(admin.accessToken))
        .send({ mcp: { enabled: false, redirectHostAllowlist: ['Claude.ai', 'chatgpt.com'] } })
        .expect(200);
      expect(res.body.data.mcp).toEqual({
        ...MCP_DEFAULTS,
        enabled: false,
        redirectHostAllowlist: ['claude.ai', 'chatgpt.com'],
      });
      const stored = context.prismaMock.systemSettings.update.mock.calls[0][0].data.value;
      expect(stored.mcp.enabled).toBe(false);
      expect(stored.ui).toEqual(DEFAULT_SYSTEM_SETTINGS.ui);
    });

    it('PATCH of another block keeps the stored mcp block', async () => {
      context.prismaMock.systemSettings.findUnique.mockResolvedValue({
        id: 'settings-1',
        key: 'global',
        value: { ...DEFAULT_SYSTEM_SETTINGS, mcp: { ...MCP_DEFAULTS, sessionIdleMinutes: 90 } } as any,
        version: 1,
        updatedAt: new Date(),
        updatedByUserId: null,
        updatedByUser: null,
      });
      const admin = await createMockAdminUser(context);
      const res = await request(context.app.getHttpServer())
        .patch('/api/system-settings')
        .set(authHeader(admin.accessToken))
        .send({ ui: { allowUserThemeOverride: false } })
        .expect(200);
      expect(res.body.data.mcp.sessionIdleMinutes).toBe(90);
    });

    it.each([
      [{ enabled: 'yes' }],
      [{ redirectHostAllowlist: ['https://claude.ai/'] }],
      [{ redirectHostAllowlist: ['not a host'] }],
      [{ sessionIdleMinutes: 4 }],
      [{ sessionIdleMinutes: 1441 }],
      [{ askQuestionTimeoutSeconds: 9 }],
      [{ askQuestionTimeoutSeconds: 221 }],
    ])('PATCH rejects invalid mcp %o with 400', async (mcp) => {
      const admin = await createMockAdminUser(context);
      await request(context.app.getHttpServer())
        .patch('/api/system-settings')
        .set(authHeader(admin.accessToken))
        .send({ mcp })
        .expect(400);
      expect(context.prismaMock.systemSettings.update).not.toHaveBeenCalled();
    });

    it('PATCH of mcp needs system_settings:write', async () => {
      const viewer = await createMockViewerUser(context);
      await request(context.app.getHttpServer())
        .patch('/api/system-settings')
        .set(authHeader(viewer.accessToken))
        .send({ mcp: { enabled: false } })
        .expect(403);
    });
  });
});
