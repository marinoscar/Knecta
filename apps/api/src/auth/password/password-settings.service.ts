import { Injectable } from '@nestjs/common';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import {
  PasswordSettings,
  resolvePasswordSettings,
} from '../../common/schemas/settings.schema';

/**
 * Reads the `auth.password` block of system settings (AUTH.8, epic #381
 * section 3.5): the password policy and the lockout read it through here.
 * Always returns a fully defaulted object, also for rows saved before the
 * block existed. The sign-in method switches are environment variables and
 * are not read here.
 */
@Injectable()
export class PasswordSettingsService {
  constructor(private readonly systemSettings: SystemSettingsService) {}

  async get(): Promise<PasswordSettings> {
    const settings = await this.systemSettings.getSettings();
    return resolvePasswordSettings(settings);
  }
}
