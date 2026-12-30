import { Test, TestingModule } from '@nestjs/testing';
import { ConflictException } from '@nestjs/common';
import { UserSettingsService } from './user-settings.service';
import { ModelChoiceService } from '../../llm/model-choice.service';
import { fixedModelChoice } from '../../../test/helpers/model-choice';
import { PrismaService } from '../../prisma/prisma.service';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../../../test/mocks/prisma.mock';
import {
  DEFAULT_USER_SETTINGS,
  UserSettingsValue,
} from '../../common/types/settings.types';

describe('UserSettingsService', () => {
  let service: UserSettingsService;
  let mockPrisma: MockPrismaService;
  let models: ReturnType<typeof fixedModelChoice>;

  const mockUserId = 'user-123';
  const PERSON = { id: mockUserId, roles: ['viewer'] };

  const mockUserSettings = {
    id: 'settings-1',
    userId: mockUserId,
    value: DEFAULT_USER_SETTINGS as any,
    version: 1,
    updatedAt: new Date(),
  };

  beforeEach(async () => {
    mockPrisma = createMockPrismaService();
    models = fixedModelChoice();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserSettingsService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: ModelChoiceService, useValue: models },
      ],
    }).compile();

    service = module.get<UserSettingsService>(UserSettingsService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('getSettings', () => {
    it('should return settings for current user', async () => {
      mockPrisma.userSettings.findUnique.mockResolvedValue(
        mockUserSettings as any,
      );

      const result = await service.getSettings(PERSON);

      expect(result).toMatchObject({
        theme: DEFAULT_USER_SETTINGS.theme,
        profile: DEFAULT_USER_SETTINGS.profile,
        version: 1,
      });
      expect(result.updatedAt).toBeDefined();
      expect(mockPrisma.userSettings.findUnique).toHaveBeenCalledWith({
        where: { userId: mockUserId },
      });
    });

    it('should create and return default settings if none exist', async () => {
      mockPrisma.userSettings.findUnique.mockResolvedValue(null);
      mockPrisma.userSettings.create.mockResolvedValue(mockUserSettings as any);

      const result = await service.getSettings(PERSON);

      expect(result).toMatchObject({
        theme: DEFAULT_USER_SETTINGS.theme,
        profile: DEFAULT_USER_SETTINGS.profile,
        version: 1,
      });
      expect(mockPrisma.userSettings.create).toHaveBeenCalledWith({
        data: {
          userId: mockUserId,
          value: DEFAULT_USER_SETTINGS as any,
        },
      });
    });
  });

  describe('replaceSettings (PUT)', () => {
    it('should replace user settings', async () => {
      const newSettings: UserSettingsValue = {
        theme: 'dark',
        profile: {
          displayName: 'John Doe',
          useProviderImage: false,
          customImageUrl: 'https://example.com/avatar.jpg',
        },
      };

      mockPrisma.userSettings.upsert.mockResolvedValue({
        ...mockUserSettings,
        value: newSettings as any,
        version: 2,
      } as any);

      mockPrisma.user.update.mockResolvedValue({} as any);

      const result = await service.replaceSettings(PERSON, newSettings);

      expect(result).toMatchObject({
        theme: newSettings.theme,
        profile: newSettings.profile,
        version: 2,
      });
      expect(mockPrisma.userSettings.upsert).toHaveBeenCalledWith({
        where: { userId: mockUserId },
        update: {
          value: newSettings as any,
          defaultModelId: null,
          defaultModelName: null,
          version: { increment: 1 },
        },
        create: {
          userId: mockUserId,
          value: newSettings as any,
          defaultModelId: null,
          defaultModelName: null,
        },
      });
    });

    it('should increment version on update', async () => {
      const newSettings: UserSettingsValue = {
        theme: 'light',
        profile: {
          useProviderImage: true,
        },
      };

      mockPrisma.userSettings.upsert.mockResolvedValue({
        ...mockUserSettings,
        value: newSettings as any,
        version: 5,
      } as any);

      mockPrisma.user.update.mockResolvedValue({} as any);

      const result = await service.replaceSettings(PERSON, newSettings);

      expect(result.version).toBe(5);
      expect(mockPrisma.userSettings.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            version: { increment: 1 },
          }),
        }),
      );
    });

    it('should sync displayName to user table when changed', async () => {
      const newSettings: UserSettingsValue = {
        theme: 'system',
        profile: {
          displayName: 'Jane Smith',
          useProviderImage: true,
        },
      };

      mockPrisma.userSettings.upsert.mockResolvedValue({
        ...mockUserSettings,
        value: newSettings as any,
      } as any);

      mockPrisma.user.update.mockResolvedValue({} as any);

      await service.replaceSettings(PERSON, newSettings);

      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { id: mockUserId },
        data: { displayName: 'Jane Smith' },
      });
    });

    it('should handle displayName set to empty string', async () => {
      const newSettings: UserSettingsValue = {
        theme: 'system',
        profile: {
          displayName: '', // Empty string
          useProviderImage: true,
        },
      };

      // The validated result contains displayName as empty string
      mockPrisma.userSettings.upsert.mockResolvedValue({
        ...mockUserSettings,
        value: {
          theme: 'system',
          profile: {
            displayName: '',
            useProviderImage: true,
          },
        } as any,
      } as any);

      mockPrisma.user.update.mockResolvedValue({} as any);

      await service.replaceSettings(PERSON, newSettings);

      // Empty string is converted to null via displayName || null logic
      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { id: mockUserId },
        data: { displayName: null },
      });
    });

    it('should not sync displayName when not provided in settings', async () => {
      const newSettings: UserSettingsValue = {
        theme: 'dark',
        profile: {
          useProviderImage: false,
        },
      };

      // When displayName is not provided, Zod schema validation won't include it
      mockPrisma.userSettings.upsert.mockResolvedValue({
        ...mockUserSettings,
        value: {
          ...newSettings,
          profile: {
            ...newSettings.profile,
            // displayName is not present in the validated result
          },
        } as any,
      } as any);

      mockPrisma.user.update.mockResolvedValue({} as any);

      await service.replaceSettings(PERSON, newSettings);

      // displayName is not in the validated result (not undefined, just missing),
      // so it should not be synced
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('patchSettings (PATCH)', () => {
    beforeEach(() => {
      mockPrisma.userSettings.findUnique.mockResolvedValue(
        mockUserSettings as any,
      );
    });

    it('should merge partial settings with existing settings', async () => {
      const partialUpdate = {
        theme: 'dark' as const,
      };

      mockPrisma.userSettings.update.mockResolvedValue({
        ...mockUserSettings,
        value: {
          theme: 'dark',
          profile: DEFAULT_USER_SETTINGS.profile,
        } as any,
        version: 2,
      } as any);

      mockPrisma.user.update.mockResolvedValue({} as any);

      const result = await service.patchSettings(PERSON, partialUpdate);

      expect(result.theme).toBe('dark');
      expect(result.profile).toEqual(DEFAULT_USER_SETTINGS.profile);
      expect(result.version).toBe(2);
    });

    it('should handle nested profile updates', async () => {
      const partialUpdate = {
        profile: {
          displayName: 'Updated Name',
        },
      };

      mockPrisma.userSettings.update.mockResolvedValue({
        ...mockUserSettings,
        value: {
          theme: DEFAULT_USER_SETTINGS.theme,
          profile: {
            displayName: 'Updated Name',
            useProviderImage: DEFAULT_USER_SETTINGS.profile.useProviderImage,
          },
        } as any,
        version: 2,
      } as any);

      mockPrisma.user.update.mockResolvedValue({} as any);

      const result = await service.patchSettings(PERSON, partialUpdate);

      expect(result.profile.displayName).toBe('Updated Name');
      expect(result.profile.useProviderImage).toBe(
        DEFAULT_USER_SETTINGS.profile.useProviderImage,
      );
    });

    it('should sync displayName when updated via patch', async () => {
      const partialUpdate = {
        profile: {
          displayName: 'Patched Name',
        },
      };

      mockPrisma.userSettings.update.mockResolvedValue({
        ...mockUserSettings,
        value: {
          theme: DEFAULT_USER_SETTINGS.theme,
          profile: {
            displayName: 'Patched Name',
            useProviderImage: DEFAULT_USER_SETTINGS.profile.useProviderImage,
          },
        } as any,
        version: 2,
      } as any);

      mockPrisma.user.update.mockResolvedValue({} as any);

      await service.patchSettings(PERSON, partialUpdate);

      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { id: mockUserId },
        data: { displayName: 'Patched Name' },
      });
    });

    it('should throw ConflictException on version mismatch', async () => {
      const partialUpdate = {
        theme: 'dark' as const,
      };

      // Current version is 1, but expected version is 2
      await expect(
        service.patchSettings(PERSON, partialUpdate, 2),
      ).rejects.toThrow(ConflictException);

      await expect(
        service.patchSettings(PERSON, partialUpdate, 2),
      ).rejects.toThrow('Settings version mismatch. Expected 2, found 1');

      // Should not call update when version mismatch
      expect(mockPrisma.userSettings.update).not.toHaveBeenCalled();
    });

    it('should succeed when expected version matches', async () => {
      const partialUpdate = {
        theme: 'dark' as const,
      };

      mockPrisma.userSettings.update.mockResolvedValue({
        ...mockUserSettings,
        value: {
          theme: 'dark',
          profile: DEFAULT_USER_SETTINGS.profile,
        } as any,
        version: 2,
      } as any);

      mockPrisma.user.update.mockResolvedValue({} as any);

      // Current version is 1, expected version is 1
      const result = await service.patchSettings(
        PERSON,
        partialUpdate,
        1,
      );

      expect(result).toBeDefined();
      expect(result.version).toBe(2);
      expect(mockPrisma.userSettings.update).toHaveBeenCalled();
    });

    it('should handle multiple profile field updates', async () => {
      const partialUpdate = {
        profile: {
          useProviderImage: false,
          customImageUrl: 'https://example.com/custom.jpg',
        },
      };

      mockPrisma.userSettings.update.mockResolvedValue({
        ...mockUserSettings,
        value: {
          theme: DEFAULT_USER_SETTINGS.theme,
          profile: {
            useProviderImage: false,
            customImageUrl: 'https://example.com/custom.jpg',
          },
        } as any,
        version: 2,
      } as any);

      mockPrisma.user.update.mockResolvedValue({} as any);

      const result = await service.patchSettings(PERSON, partialUpdate);

      expect(result.profile.useProviderImage).toBe(false);
      expect(result.profile.customImageUrl).toBe(
        'https://example.com/custom.jpg',
      );
    });
  });

  describe('default model (#1393)', () => {
    const MODEL = { id: '7d3c4e8a-0b0e-4a43-9d3c-2f8a5a7c1e01', name: 'Fast' };
    const written = (method: 'update' | 'upsert') => mockPrisma.userSettings[method].mock.calls.at(-1)![0] as any;
    const stored = (over = {}) => mockPrisma.userSettings.findUnique.mockResolvedValue({ ...mockUserSettings, ...over } as any);

    beforeEach(() => {
      stored();
      mockPrisma.userSettings.update.mockResolvedValue(mockUserSettings as any);
      mockPrisma.userSettings.upsert.mockResolvedValue(mockUserSettings as any);
    });

    it('PATCH stores the model with its name, beside the JSON, and ends an earlier defaultProvider', async () => {
      stored({ value: { ...DEFAULT_USER_SETTINGS, defaultProvider: 'openai' } });
      models.usableModel.mockResolvedValue(MODEL);
      await service.patchSettings(PERSON, { defaultModelId: MODEL.id });
      expect(models.usableModel).toHaveBeenCalledWith(PERSON, MODEL.id);
      expect(written('update').data).toMatchObject({ defaultModelId: MODEL.id, defaultModelName: 'Fast' });
      expect(written('update').data.value).not.toHaveProperty('defaultProvider');
    });

    it('PATCH null goes back to the default of the platform', async () => {
      await service.patchSettings(PERSON, { defaultModelId: null });
      expect(written('update').data).toMatchObject({ defaultModelId: null, defaultModelName: null });
      expect(models.usableModel).not.toHaveBeenCalled();
    });

    it('PATCH without it changes neither the model nor an earlier defaultProvider', async () => {
      stored({ value: { ...DEFAULT_USER_SETTINGS, defaultProvider: 'openai' } });
      await service.patchSettings(PERSON, { theme: 'dark' });
      expect(written('update').data).not.toHaveProperty('defaultModelId');
      expect(written('update').data.value).toMatchObject({ defaultProvider: 'openai', theme: 'dark' });
    });

    it.each(['PATCH', 'PUT'])('%s of a model the person cannot use is 400 and writes nothing', async (method) => {
      const { theme, profile } = DEFAULT_USER_SETTINGS;
      const call = method === 'PATCH' ? service.patchSettings(PERSON, { defaultModelId: MODEL.id }) : service.replaceSettings(PERSON, { theme, profile, defaultModelId: MODEL.id });
      await expect(call).rejects.toMatchObject({ status: 400, response: { code: 'MODEL_NOT_AVAILABLE' } });
      expect(mockPrisma.userSettings.update).not.toHaveBeenCalled();
      expect(mockPrisma.userSettings.upsert).not.toHaveBeenCalled();
    });

    it('PUT that sends back the stored model is accepted, also after the person lost it', async () => {
      stored({ defaultModelId: MODEL.id });
      const { theme, profile } = DEFAULT_USER_SETTINGS;
      await service.replaceSettings(PERSON, { theme, profile, defaultModelId: MODEL.id });
      expect(written('upsert').update).not.toHaveProperty('defaultModelId');
    });

    it('the answer has the id and no provider', async () => {
      stored({ defaultModelId: MODEL.id, value: { ...DEFAULT_USER_SETTINGS } });
      const answer = await service.getSettings(PERSON);
      expect(answer).toMatchObject({ defaultModelId: MODEL.id });
      expect(answer).not.toHaveProperty('defaultProvider');
    });
  });

  describe('nested settings (notifications, dataAgent)', () => {
    const stored = {
      ...mockUserSettings,
      value: {
        ...DEFAULT_USER_SETTINGS,
        notifications: { browser: true, email: false },
        dataAgent: { activityLogOpen: true },
      } as any,
    };

    it('getSettings returns notifications and dataAgent', async () => {
      mockPrisma.userSettings.findUnique.mockResolvedValue(stored as any);

      const result = await service.getSettings(PERSON);

      expect(result.notifications).toEqual({ browser: true, email: false });
      expect(result.dataAgent).toEqual({ activityLogOpen: true });
    });

    it('PATCH of another key keeps stored notifications and dataAgent', async () => {
      mockPrisma.userSettings.findUnique.mockResolvedValue(stored as any);
      mockPrisma.userSettings.update.mockImplementation(
        (args: any) =>
          ({ ...stored, value: args.data.value, version: 2 }) as any,
      );

      const result = await service.patchSettings(PERSON, {
        theme: 'dark',
      });

      const written = (mockPrisma.userSettings.update.mock.calls[0][0] as any)
        .data.value as UserSettingsValue;
      expect(written.notifications).toEqual({ browser: true, email: false });
      expect(written.dataAgent).toEqual({ activityLogOpen: true });
      expect(result.theme).toBe('dark');
      expect(result.dataAgent).toEqual({ activityLogOpen: true });
    });

    it('PATCH dataAgent.activityLogOpen merges into stored dataAgent', async () => {
      mockPrisma.userSettings.findUnique.mockResolvedValue(stored as any);
      mockPrisma.userSettings.update.mockImplementation(
        (args: any) =>
          ({ ...stored, value: args.data.value, version: 2 }) as any,
      );

      const result = await service.patchSettings(PERSON, {
        dataAgent: { activityLogOpen: false },
      });

      expect(result.dataAgent).toEqual({ activityLogOpen: false });
      expect(result.notifications).toEqual({ browser: true, email: false });
    });

    it('PATCH notifications merges key by key', async () => {
      mockPrisma.userSettings.findUnique.mockResolvedValue(stored as any);
      mockPrisma.userSettings.update.mockImplementation(
        (args: any) =>
          ({ ...stored, value: args.data.value, version: 2 }) as any,
      );

      const result = await service.patchSettings(PERSON, {
        notifications: { sms: true },
      });

      expect(result.notifications).toEqual({
        browser: true,
        email: false,
        sms: true,
      });
    });

    it('PATCH on settings without the nested objects adds none', async () => {
      mockPrisma.userSettings.findUnique.mockResolvedValue(
        mockUserSettings as any,
      );
      mockPrisma.userSettings.update.mockImplementation(
        (args: any) =>
          ({ ...mockUserSettings, value: args.data.value, version: 2 }) as any,
      );

      await service.patchSettings(PERSON, { theme: 'light' });

      const written = (mockPrisma.userSettings.update.mock.calls[0][0] as any)
        .data.value;
      expect(written).not.toHaveProperty('notifications');
      expect(written).not.toHaveProperty('dataAgent');
    });

    it('PUT stores and returns dataAgent', async () => {
      mockPrisma.userSettings.upsert.mockImplementation(
        (args: any) =>
          ({ ...mockUserSettings, value: args.update.value, version: 2 }) as any,
      );

      const result = await service.replaceSettings(PERSON, {
        theme: 'system',
        profile: { useProviderImage: true },
        dataAgent: { activityLogOpen: true },
      });

      expect(result.dataAgent).toEqual({ activityLogOpen: true });
    });
  });

  describe('updateProfileImage', () => {
    beforeEach(() => {
      mockPrisma.userSettings.findUnique.mockResolvedValue(
        mockUserSettings as any,
      );
      mockPrisma.userSettings.update.mockResolvedValue({
        ...mockUserSettings,
        version: 2,
      } as any);
      mockPrisma.user.update.mockResolvedValue({} as any);
    });

    it('should update profile image preference', async () => {
      await service.updateProfileImage(
        PERSON,
        false,
        'https://example.com/custom.jpg',
      );

      expect(mockPrisma.userSettings.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: mockUserId },
          data: expect.objectContaining({
            value: expect.objectContaining({
              profile: expect.objectContaining({
                useProviderImage: false,
                customImageUrl: 'https://example.com/custom.jpg',
              }),
            }),
          }),
        }),
      );
    });
  });

  describe('updateTheme', () => {
    beforeEach(() => {
      mockPrisma.userSettings.findUnique.mockResolvedValue(
        mockUserSettings as any,
      );
      mockPrisma.userSettings.update.mockResolvedValue({
        ...mockUserSettings,
        value: {
          ...DEFAULT_USER_SETTINGS,
          theme: 'dark',
        } as any,
        version: 2,
      } as any);
      mockPrisma.user.update.mockResolvedValue({} as any);
    });

    it('should update theme preference', async () => {
      const result = await service.updateTheme(PERSON, 'dark');

      expect(result.theme).toBe('dark');
      expect(mockPrisma.userSettings.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: mockUserId },
          data: expect.objectContaining({
            value: expect.objectContaining({
              theme: 'dark',
            }),
          }),
        }),
      );
    });
  });
});
