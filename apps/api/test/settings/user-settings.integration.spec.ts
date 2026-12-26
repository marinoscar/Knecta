import request from 'supertest';
import {
  TestContext,
  createTestApp,
  closeTestApp,
} from '../helpers/test-app.helper';
import { resetPrismaMock } from '../mocks/prisma.mock';
import { setupBaseMocks } from '../fixtures/mock-setup.helper';
import {
  createMockTestUser,
  createMockViewerUser,
  authHeader,
} from '../helpers/auth-mock.helper';
import {
  DEFAULT_USER_SETTINGS,
  UserSettingsValue,
} from '../../src/common/types/settings.types';

describe('User Settings Integration', () => {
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

  describe('GET /api/user-settings', () => {
    it('should return 401 without auth', async () => {
      await request(context.app.getHttpServer())
        .get('/api/user-settings')
        .expect(401);
    });

    it('should return current user settings', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.userSettings.findUnique.mockResolvedValue({
        id: `settings-${user.id}`,
        userId: user.id,
        value: DEFAULT_USER_SETTINGS as any,
        version: 1,
        updatedAt: new Date(),
      });

      const response = await request(context.app.getHttpServer())
        .get('/api/user-settings')
        .set(authHeader(user.accessToken))
        .expect(200);

      expect(response.body.data).toMatchObject({
        theme: DEFAULT_USER_SETTINGS.theme,
        profile: DEFAULT_USER_SETTINGS.profile,
        version: 1,
      });
      expect(response.body.data.updatedAt).toBeDefined();
    });

    it('should create default settings if none exist', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.userSettings.findUnique.mockResolvedValue(null);
      context.prismaMock.userSettings.create.mockResolvedValue({
        id: `settings-${user.id}`,
        userId: user.id,
        value: DEFAULT_USER_SETTINGS as any,
        version: 1,
        updatedAt: new Date(),
      });

      const response = await request(context.app.getHttpServer())
        .get('/api/user-settings')
        .set(authHeader(user.accessToken))
        .expect(200);

      expect(response.body.data).toMatchObject({
        theme: DEFAULT_USER_SETTINGS.theme,
        profile: DEFAULT_USER_SETTINGS.profile,
      });
    });
  });

  describe('PUT /api/user-settings', () => {
    const newSettings: UserSettingsValue = {
      theme: 'dark',
      profile: {
        displayName: 'John Doe',
        useProviderImage: false,
        customImageUrl: 'https://example.com/avatar.jpg',
      },
    };

    it('should return 401 without auth', async () => {
      await request(context.app.getHttpServer())
        .put('/api/user-settings')
        .send(newSettings)
        .expect(401);
    });

    it('should return 400 with invalid settings structure', async () => {
      const user = await createMockTestUser(context);

      const invalidSettings = {
        theme: 'invalid-theme',
        profile: {
          useProviderImage: true,
        },
      };

      await request(context.app.getHttpServer())
        .put('/api/user-settings')
        .set(authHeader(user.accessToken))
        .send(invalidSettings)
        .expect(400);
    });

    it('should return 400 with missing required fields', async () => {
      const user = await createMockTestUser(context);

      const incompleteSettings = {
        theme: 'dark',
        // Missing profile field
      };

      await request(context.app.getHttpServer())
        .put('/api/user-settings')
        .set(authHeader(user.accessToken))
        .send(incompleteSettings)
        .expect(400);
    });

    it('should return 400 with invalid URL in customImageUrl', async () => {
      const user = await createMockTestUser(context);

      const invalidUrlSettings = {
        theme: 'dark',
        profile: {
          useProviderImage: false,
          customImageUrl: 'not-a-valid-url',
        },
      };

      await request(context.app.getHttpServer())
        .put('/api/user-settings')
        .set(authHeader(user.accessToken))
        .send(invalidUrlSettings)
        .expect(400);
    });

    it('should return 400 with displayName exceeding max length', async () => {
      const user = await createMockTestUser(context);

      const tooLongName = 'a'.repeat(101); // Max is 100

      const invalidSettings = {
        theme: 'dark',
        profile: {
          displayName: tooLongName,
          useProviderImage: true,
        },
      };

      await request(context.app.getHttpServer())
        .put('/api/user-settings')
        .set(authHeader(user.accessToken))
        .send(invalidSettings)
        .expect(400);
    });
  });

  describe('PATCH /api/user-settings', () => {
    beforeEach(() => {
      const mockSettings = {
        id: 'settings-1',
        userId: 'user-1',
        value: DEFAULT_USER_SETTINGS as any,
        version: 1,
        updatedAt: new Date(),
      };
      context.prismaMock.userSettings.findUnique.mockResolvedValue(mockSettings);
    });

    it('should return 401 without auth', async () => {
      await request(context.app.getHttpServer())
        .patch('/api/user-settings')
        .send({ theme: 'dark' })
        .expect(401);
    });

    it('should merge partial settings', async () => {
      const user = await createMockTestUser(context);

      const partialUpdate = { theme: 'dark' as const };

      context.prismaMock.userSettings.update.mockResolvedValue({
        id: `settings-${user.id}`,
        userId: user.id,
        value: {
          theme: 'dark',
          profile: DEFAULT_USER_SETTINGS.profile,
        } as any,
        version: 2,
        updatedAt: new Date(),
      });

      context.prismaMock.user.update.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .patch('/api/user-settings')
        .set(authHeader(user.accessToken))
        .send(partialUpdate)
        .expect(200);

      expect(response.body.data.theme).toBe('dark');
      expect(response.body.data.profile).toEqual(DEFAULT_USER_SETTINGS.profile);
      expect(response.body.data.version).toBe(2);
    });

    it('should update theme preference', async () => {
      const user = await createMockTestUser(context);

      const partialUpdate = { theme: 'light' as const };

      context.prismaMock.userSettings.update.mockResolvedValue({
        id: `settings-${user.id}`,
        userId: user.id,
        value: {
          theme: 'light',
          profile: DEFAULT_USER_SETTINGS.profile,
        } as any,
        version: 2,
        updatedAt: new Date(),
      });

      context.prismaMock.user.update.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .patch('/api/user-settings')
        .set(authHeader(user.accessToken))
        .send(partialUpdate)
        .expect(200);

      expect(response.body.data.theme).toBe('light');
    });

    it('should return 409 on version mismatch', async () => {
      const user = await createMockTestUser(context);

      const partialUpdate = { theme: 'dark' as const };

      // Current version is 1, but If-Match header expects version 2
      const response = await request(context.app.getHttpServer())
        .patch('/api/user-settings')
        .set(authHeader(user.accessToken))
        .set('If-Match', '2')
        .send(partialUpdate)
        .expect(409);

      expect(response.body.message).toContain('version mismatch');
    });

    it('should succeed when If-Match matches current version', async () => {
      const user = await createMockTestUser(context);

      const partialUpdate = { theme: 'dark' as const };

      context.prismaMock.userSettings.update.mockResolvedValue({
        id: `settings-${user.id}`,
        userId: user.id,
        value: {
          theme: 'dark',
          profile: DEFAULT_USER_SETTINGS.profile,
        } as any,
        version: 2,
        updatedAt: new Date(),
      });

      context.prismaMock.user.update.mockResolvedValue({} as any);

      // Current version is 1, If-Match header expects version 1
      const response = await request(context.app.getHttpServer())
        .patch('/api/user-settings')
        .set(authHeader(user.accessToken))
        .set('If-Match', '1')
        .send(partialUpdate)
        .expect(200);

      expect(response.body.data.version).toBe(2);
    });

    it('should work without If-Match header', async () => {
      const user = await createMockTestUser(context);

      const partialUpdate = { theme: 'dark' as const };

      context.prismaMock.userSettings.update.mockResolvedValue({
        id: `settings-${user.id}`,
        userId: user.id,
        value: {
          theme: 'dark',
          profile: DEFAULT_USER_SETTINGS.profile,
        } as any,
        version: 2,
        updatedAt: new Date(),
      });

      context.prismaMock.user.update.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .patch('/api/user-settings')
        .set(authHeader(user.accessToken))
        .send(partialUpdate)
        .expect(200);

      expect(response.body.data.version).toBe(2);
    });

    it('should return 400 with invalid partial update', async () => {
      const user = await createMockTestUser(context);

      const invalidUpdate = { theme: 'invalid-theme' };

      await request(context.app.getHttpServer())
        .patch('/api/user-settings')
        .set(authHeader(user.accessToken))
        .send(invalidUpdate)
        .expect(400);
    });

    it('should handle multiple profile field updates', async () => {
      const user = await createMockTestUser(context);

      const partialUpdate = {
        profile: {
          useProviderImage: false,
          customImageUrl: 'https://example.com/custom.jpg',
        },
      };

      context.prismaMock.userSettings.update.mockResolvedValue({
        id: `settings-${user.id}`,
        userId: user.id,
        value: {
          theme: DEFAULT_USER_SETTINGS.theme,
          profile: {
            useProviderImage: false,
            customImageUrl: 'https://example.com/custom.jpg',
          },
        } as any,
        version: 2,
        updatedAt: new Date(),
      });

      context.prismaMock.user.update.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .patch('/api/user-settings')
        .set(authHeader(user.accessToken))
        .send(partialUpdate)
        .expect(200);

      expect(response.body.data.profile.useProviderImage).toBe(false);
      expect(response.body.data.profile.customImageUrl).toBe(
        'https://example.com/custom.jpg',
      );
    });

    it('should update defaultProvider in user settings', async () => {
      const user = await createMockTestUser(context);

      const partialUpdate = {
        defaultProvider: 'anthropic',
      };

      context.prismaMock.userSettings.update.mockResolvedValue({
        id: `settings-${user.id}`,
        userId: user.id,
        value: {
          theme: DEFAULT_USER_SETTINGS.theme,
          profile: DEFAULT_USER_SETTINGS.profile,
          defaultProvider: 'anthropic',
        } as any,
        version: 2,
        updatedAt: new Date(),
      });

      context.prismaMock.user.update.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .patch('/api/user-settings')
        .set(authHeader(user.accessToken))
        .send(partialUpdate)
        .expect(200);

      expect(response.body.data.defaultProvider).toBe('anthropic');
    });

    it('should return defaultProvider in GET response', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.userSettings.findUnique.mockResolvedValue({
        id: `settings-${user.id}`,
        userId: user.id,
        value: {
          ...DEFAULT_USER_SETTINGS,
          defaultProvider: 'openai',
        } as any,
        version: 1,
        updatedAt: new Date(),
      });

      const response = await request(context.app.getHttpServer())
        .get('/api/user-settings')
        .set(authHeader(user.accessToken))
        .expect(200);

      expect(response.body.data.defaultProvider).toBe('openai');
    });

    it('should preserve defaultProvider during theme-only PATCH', async () => {
      const user = await createMockTestUser(context);

      // Mock existing settings with defaultProvider
      context.prismaMock.userSettings.findUnique.mockResolvedValue({
        id: `settings-${user.id}`,
        userId: user.id,
        value: {
          ...DEFAULT_USER_SETTINGS,
          defaultProvider: 'anthropic',
        } as any,
        version: 1,
        updatedAt: new Date(),
      });

      const partialUpdate = { theme: 'dark' as const };

      context.prismaMock.userSettings.update.mockResolvedValue({
        id: `settings-${user.id}`,
        userId: user.id,
        value: {
          theme: 'dark',
          profile: DEFAULT_USER_SETTINGS.profile,
          defaultProvider: 'anthropic', // Should be preserved
        } as any,
        version: 2,
        updatedAt: new Date(),
      });

      context.prismaMock.user.update.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .patch('/api/user-settings')
        .set(authHeader(user.accessToken))
        .send(partialUpdate)
        .expect(200);

      expect(response.body.data.theme).toBe('dark');
      expect(response.body.data.defaultProvider).toBe('anthropic');
    });
  });


  describe('time zone (TZ.1)', () => {
    let stored: any;
    let user: Awaited<ReturnType<typeof createMockTestUser>>;

    beforeEach(async () => {
      user = await createMockTestUser(context);
      stored = { ...DEFAULT_USER_SETTINGS };
      const row = () => ({ id: 'settings-1', userId: user.id, value: stored, version: 1, updatedAt: new Date() });
      context.prismaMock.userSettings.findUnique.mockImplementation((async () => row()) as any);
      context.prismaMock.userSettings.update.mockImplementation((async ({ data }: any) => {
        stored = data.value;
        return row();
      }) as any);
      context.prismaMock.userSettings.upsert.mockImplementation((async ({ update }: any) => {
        stored = update.value;
        return row();
      }) as any);
    });

    const send = (method: 'patch' | 'put', body: object) =>
      request(context.app.getHttpServer())[method]('/api/user-settings').set(authHeader(user.accessToken)).send(body);

    it('sets, keeps and removes the zone with PATCH', async () => {
      const set = await send('patch', { timeZone: 'America/Bogota' }).expect(200);
      expect(set.body.data.timeZone).toBe('America/Bogota');

      const kept = await send('patch', { theme: 'dark' }).expect(200);
      expect(kept.body.data.timeZone).toBe('America/Bogota');

      const removed = await send('patch', { timeZone: null }).expect(200);
      expect(removed.body.data).not.toHaveProperty('timeZone');
      expect(stored).not.toHaveProperty('timeZone');
    });

    it('takes the zone with PUT and removes it when the body has none', async () => {
      const set = await send('put', { ...DEFAULT_USER_SETTINGS, timeZone: 'Asia/Kolkata' }).expect(200);
      expect(set.body.data.timeZone).toBe('Asia/Kolkata');

      const removed = await send('put', DEFAULT_USER_SETTINGS).expect(200);
      expect(removed.body.data).not.toHaveProperty('timeZone');
    });

    it('drops a stored value that is not a zone on the next PATCH', async () => {
      stored = { ...DEFAULT_USER_SETTINGS, timeZone: 'Mars/Olympus' };
      await send('patch', { theme: 'dark' }).expect(200);
      expect(stored).not.toHaveProperty('timeZone');
    });

    it.each(['+02:00', 'CST', 'Mars/Olympus', ''])('answers 400 for %p', async (timeZone) => {
      await send('patch', { timeZone }).expect(400);
      await send('put', { ...DEFAULT_USER_SETTINGS, timeZone }).expect(400);
      expect(stored).toEqual(DEFAULT_USER_SETTINGS);
    });

    it('does not take null with PUT', async () => {
      await send('put', { ...DEFAULT_USER_SETTINGS, timeZone: null }).expect(400);
    });
  });
});
