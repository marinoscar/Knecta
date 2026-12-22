import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { isPasswordSignInForced } from '../sign-in-methods';

/** Email and password sign-in state (#477). */
export interface PasswordSignInState {
  /** Effective: the setting is on, or it is forced on. */
  enabled: boolean;
  /** The stored `auth.password.enabled` setting. */
  setting: boolean;
  /** No single sign-on provider is configured, so it cannot be off. */
  forced: boolean;
}

/** How long the state is kept in process before the settings row is read again. */
export const PASSWORD_SIGN_IN_CACHE_MS = 5_000;

/**
 * The one source of truth for "is email and password sign-in on" (#477).
 *
 * Effective state = the `auth.password.enabled` system setting OR no single
 * sign-on provider configured (otherwise nobody could ever sign in). Read by
 * `PasswordEnabledGuard`, `GET /api/auth/providers`, the users admin routes,
 * the first-administrator bootstrap and `GET /api/admin/auth-status`.
 *
 * The setting is kept for a few seconds in process; a change through
 * {@link setSetting} clears it at once, so the switch takes effect without a
 * restart.
 */
@Injectable()
export class PasswordSignInService {
  private cached: { setting: boolean; at: number } | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly systemSettings: SystemSettingsService,
  ) {}

  /** True when no single sign-on provider is configured. */
  isForced(): boolean {
    return isPasswordSignInForced(this.config);
  }

  async getState(): Promise<PasswordSignInState> {
    const forced = this.isForced();
    const setting = await this.readSetting();
    return { enabled: setting || forced, setting, forced };
  }

  /** Effective state: password routes answer 404 while this is false. */
  async isEnabled(): Promise<boolean> {
    // Forced on needs no database read.
    if (this.isForced()) return true;
    return this.readSetting();
  }

  /**
   * Writes the setting (audited by SystemSettingsService) and clears the
   * cache. Callers check who may switch it; this method does not.
   */
  async setSetting(
    enabled: boolean,
    actorUserId: string | null,
  ): Promise<{ previous: boolean; changed: boolean }> {
    try {
      return await this.systemSettings.setPasswordSignInSetting(enabled, actorUserId);
    } finally {
      this.invalidate();
    }
  }

  /** Forget the cached setting. */
  invalidate(): void {
    this.cached = null;
  }

  private async readSetting(): Promise<boolean> {
    const now = Date.now();
    if (this.cached && now - this.cached.at < PASSWORD_SIGN_IN_CACHE_MS) {
      return this.cached.setting;
    }
    const setting = await this.systemSettings.getPasswordSignInSetting();
    this.cached = { setting, at: now };
    return setting;
  }
}
