import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { ModelChoiceService } from '../../llm/model-choice.service';
import { PrismaService } from '../../prisma/prisma.service';
import { UpdateUserSettingsDto } from '../dto/update-user-settings.dto';
import { PatchUserSettingsDto } from '../dto/update-user-settings.dto';
import {
  DEFAULT_USER_SETTINGS,
  UserSettingsValue,
} from '../../common/types/settings.types';
import { userSettingsSchema } from '../../common/schemas/settings.schema';
import { isValidTimeZone } from '../../common/time/time-zone';

@Injectable()
export class UserSettingsService {
  private readonly logger = new Logger(UserSettingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly models: ModelChoiceService,
  ) {}

  /**
   * Get user settings for current user
   * Creates default settings if none exist
   */
  async getSettings(person: PersonActor) {
    return this.toResponse(await this.readRow(person.id), person);
  }

  private async readRow(userId: string) {
    let settings = await this.prisma.userSettings.findUnique({
      where: { userId },
    });

    // Create default settings if not found
    if (!settings) {
      settings = await this.prisma.userSettings.create({
        data: {
          userId,
          value: DEFAULT_USER_SETTINGS as any,
        },
      });
      this.logger.log(`Created default settings for user: ${userId}`);
    }

    return settings;
  }

  /**
   * Replace user settings (PUT)
   */
  async replaceSettings(person: PersonActor, dto: UpdateUserSettingsDto) {
    const userId = person.id;
    const { defaultModelId = null, defaultProvider: _ignored, ...rest } = dto;
    // Validate against schema
    const validated = userSettingsSchema.parse(rest);
    // A client that sends back what it read is not refused for a model the person lost since
    const stored = defaultModelId && (await this.prisma.userSettings.findUnique({ where: { userId }, select: { defaultModelId: true } }));
    const unchanged = !!stored && stored.defaultModelId === defaultModelId?.toLowerCase();
    const defaultModel = unchanged ? {} : await this.defaultModelColumns(person, defaultModelId);

    const settings = await this.storing(() =>
      this.prisma.userSettings.upsert({
        where: { userId },
        update: {
          value: validated as any,
          ...defaultModel,
          version: { increment: 1 },
        },
        create: {
          userId,
          value: validated as any,
          ...defaultModel,
        },
      }),
    );

    // Sync display name to user table if provided
    if (validated.profile.displayName !== undefined) {
      await this.syncDisplayName(userId, validated.profile.displayName);
    }

    this.logger.log(`Settings replaced for user: ${userId}`);

    return this.toResponse(settings, person);
  }

  /**
   * Partial update user settings (PATCH)
   * Uses JSON Merge Patch semantics
   */
  async patchSettings(
    person: PersonActor,
    dto: PatchUserSettingsDto,
    expectedVersion?: number,
  ) {
    const userId = person.id;
    // Get current settings
    const row = await this.readRow(userId);
    const current = { ...(row.value as unknown as UserSettingsValue), version: row.version };

    // Optimistic concurrency check
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new ConflictException(
        `Settings version mismatch. Expected ${expectedVersion}, found ${current.version}`,
      );
    }

    // Absent keeps the default model; a choice also ends an earlier `defaultProvider`
    const defaultModel = dto.defaultModelId === undefined ? null : await this.defaultModelColumns(person, dto.defaultModelId);

    // Absent keeps the zone, null removes it. A stored value that is no longer
    // a zone is dropped: it must not block changes to other settings.
    const storedZone =
      current.timeZone && isValidTimeZone(current.timeZone) ? current.timeZone : undefined;
    const timeZone = dto.timeZone === undefined ? storedZone : dto.timeZone;

    // Merge with existing settings
    const merged: UserSettingsValue = {
      theme: dto.theme ?? current.theme,
      profile: {
        displayName:
          dto.profile?.displayName !== undefined
            ? dto.profile.displayName
            : current.profile.displayName,
        useProviderImage:
          dto.profile?.useProviderImage !== undefined
            ? dto.profile.useProviderImage
            : current.profile.useProviderImage,
        customImageUrl:
          dto.profile?.customImageUrl !== undefined
            ? dto.profile.customImageUrl
            : current.profile.customImageUrl,
      },
      ...(!defaultModel && current.defaultProvider ? { defaultProvider: current.defaultProvider } : {}),
      // Nested objects merge key by key; an absent object keeps what is stored
      ...(current.notifications || dto.notifications
        ? { notifications: { ...current.notifications, ...dto.notifications } }
        : {}),
      ...(current.dataAgent || dto.dataAgent
        ? { dataAgent: { ...current.dataAgent, ...dto.dataAgent } }
        : {}),
      ...(timeZone ? { timeZone } : {}),
    };

    // Validate merged result
    const validated = userSettingsSchema.parse(merged);

    const settings = await this.storing(() =>
      this.prisma.userSettings.update({
        where: { userId },
        data: {
          value: validated as any,
          ...defaultModel,
          version: { increment: 1 },
        },
      }),
    );

    // Sync display name to user table if changed
    if (dto.profile?.displayName !== undefined) {
      await this.syncDisplayName(userId, dto.profile.displayName);
    }

    this.logger.log(`Settings patched for user: ${userId}`);

    return this.toResponse(settings, person);
  }

  /** The two columns of the default model. 400 for one the person cannot use, whether or not it exists. */
  private async defaultModelColumns(person: PersonActor, id: string | null) {
    if (id === null) return { defaultModelId: null, defaultModelName: null };
    const model = await this.models.usableModel(person, id);
    if (!model) throw defaultModelNotAvailable();
    return { defaultModelId: model.id, defaultModelName: model.name };
  }

  /** A write that refers to a model deleted since it was checked. */
  private async storing<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') throw defaultModelNotAvailable();
      throw error;
    }
  }

  /** The stored value as the API returns it: every user setting, then version fields. */
  private async toResponse(
    settings: { value: unknown; defaultModelId: string | null; updatedAt: Date; version: number },
    person: PersonActor,
  ) {
    const value = settings.value as unknown as UserSettingsValue;
    return {
      theme: value.theme,
      profile: value.profile,
      defaultModelId: await this.models.defaultModelIdOf(person, settings),
      notifications: value.notifications,
      dataAgent: value.dataAgent,
      timeZone: value.timeZone,
      updatedAt: settings.updatedAt,
      version: settings.version,
    };
  }

  /**
   * Sync display name from settings to user table
   */
  private async syncDisplayName(
    userId: string,
    displayName: string | undefined,
  ) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { displayName: displayName || null },
    });
  }

  /**
   * Update profile image preference
   */
  async updateProfileImage(
    person: PersonActor,
    useProviderImage: boolean,
    customImageUrl?: string | null,
  ) {
    return this.patchSettings(person, {
      profile: {
        useProviderImage,
        customImageUrl,
      },
    });
  }

  /**
   * Update theme preference
   */
  async updateTheme(person: PersonActor, theme: 'light' | 'dark' | 'system') {
    return this.patchSettings(person, { theme });
  }
}

const defaultModelNotAvailable = () =>
  new BadRequestException({ code: 'MODEL_NOT_AVAILABLE', message: 'This model is not available to you. Choose another one.' });
