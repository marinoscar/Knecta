import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { errorKind } from '../common/utils/error-kind';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { setFullCopyEvery } from './history-settings';

/** How long an API process may lag behind a change. */
export const HISTORY_SETTINGS_REFRESH_MS = 60_000;

/**
 * Keeps `changeHistory.fullCopyEvery` in memory for the recorders (#1171),
 * which cannot read it themselves (`fullCopyEvery`): at the start and once a
 * minute, so a change counts in every API process. When it cannot be read, the
 * last value stays.
 */
@Injectable()
export class HistorySettingsService implements OnModuleInit {
  private readonly logger = new Logger(HistorySettingsService.name);

  constructor(private readonly systemSettings: SystemSettingsService) {}

  async onModuleInit(): Promise<void> {
    await this.refresh();
  }

  /** Never throws. */
  @Interval('change-history-settings', HISTORY_SETTINGS_REFRESH_MS)
  async refresh(): Promise<void> {
    try {
      setFullCopyEvery((await this.systemSettings.getChangeHistorySettings()).fullCopyEvery);
    } catch (error) {
      this.logger.warn(`The changeHistory settings could not be read (${errorKind(error)}); the last ones stay`);
    }
  }
}
