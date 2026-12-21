import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthService } from '../auth.service';
import { CredentialService } from './credential.service';
import { PasswordHasher } from './password-hasher';
import { PasswordPolicy, passwordPolicyException } from './password-policy';
import { PasswordSettingsService } from './password-settings.service';
import { isLocked } from './lockout';
import { accountLocked } from './password-login.service';

/**
 * How recent the session's sign-in must be to set a password without the
 * current one (no password yet, or "must change"): 10 minutes.
 */
export const FRESH_SESSION_SECONDS = 10 * 60;

export const INVALID_CURRENT_PASSWORD_MESSAGE = 'The current password is not correct.';
export const REAUTH_REQUIRED_MESSAGE = 'Sign in again, then set your password within 10 minutes.';

export interface PasswordChangeCaller {
  id: string;
  email: string;
  /** Session sign-in time from the access token (`auth_time`, seconds). */
  authTime?: number;
}

export interface PasswordChangeResult {
  /** True when the user had no password before (`auth.password_set`). */
  firstPassword: boolean;
  /** Other sessions signed out. */
  revokedSessions: number;
}

function invalidCurrentPassword(message = INVALID_CURRENT_PASSWORD_MESSAGE): UnauthorizedException {
  return new UnauthorizedException({ code: 'INVALID_CURRENT_PASSWORD', message });
}

function reauthRequired(): UnauthorizedException {
  return new UnauthorizedException({ code: 'REAUTH_REQUIRED', message: REAUTH_REQUIRED_MESSAGE });
}

/**
 * A signed-in user changes or sets their own password (AUTH.6, epic #381).
 *
 * - With a password: `currentPassword` is verified. A wrong one counts toward
 *   the same lockout as sign-in (`auth.password.lockoutThreshold`), so a
 *   stolen session cannot guess it; once locked the route answers 423.
 * - Without `currentPassword`: allowed only when the user has no password yet
 *   (single sign-on user setting a first one) or the password must change
 *   (forced change after a temporary password), and only from a session that
 *   signed in less than 10 minutes ago (`auth_time`); else 401 REAUTH_REQUIRED.
 * - The new password passes the policy and differs from the current one.
 * - Writes through CredentialService (clears "must change" and the lock),
 *   revokes every other session (refresh token) and keeps the caller's.
 *
 * Never logs or audits a password or a hash: ids, codes and counts only.
 */
@Injectable()
export class PasswordChangeService {
  private readonly logger = new Logger(PasswordChangeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly authService: AuthService,
    private readonly credentials: CredentialService,
    private readonly hasher: PasswordHasher,
    private readonly policy: PasswordPolicy,
    private readonly settings: PasswordSettingsService,
  ) {}

  async change(
    caller: PasswordChangeCaller,
    body: { currentPassword?: string; newPassword: string },
    keepRefreshToken?: string,
    now: Date = new Date(),
  ): Promise<PasswordChangeResult> {
    const credential = await this.credentials.getForVerification(caller.id);

    if (credential && isLocked(credential, now)) {
      throw accountLocked(credential.lockedUntil!, now);
    }

    if (credential && body.currentPassword !== undefined) {
      const matches = await this.hasher.verify(credential.passwordHash, body.currentPassword);
      if (!matches) {
        const settings = await this.settings.get();
        const failure = await this.credentials.recordFailure(credential, settings, now);
        await this.audit('auth.password_change_failed', caller.id, {
          reason: 'wrong_current_password',
          failedAttempts: failure.failedAttempts,
        });
        if (failure.lockedNow) {
          await this.audit('auth.password_locked', caller.id, {
            lockoutMinutes: settings.lockoutMinutes,
            threshold: settings.lockoutThreshold,
          });
          throw accountLocked(failure.lockedUntil!, now);
        }
        throw invalidCurrentPassword();
      }
    } else {
      // No current password to check: only a first password or a forced
      // change, and only from a fresh sign-in.
      if (credential && !credential.mustChange) {
        throw invalidCurrentPassword('Enter your current password.');
      }
      if (!this.isFreshSession(caller.authTime, now)) {
        throw reauthRequired();
      }
    }

    const result = await this.policy.check(body.newPassword, caller.email);
    if (credential && (await this.hasher.verify(credential.passwordHash, body.newPassword))) {
      result.failures.push('same_as_current');
      result.ok = false;
    }
    if (!result.ok) throw passwordPolicyException(result);

    await this.credentials.setPassword(
      { id: caller.id, email: caller.email },
      body.newPassword,
      { mustChange: false, setById: null },
    );
    const revokedSessions = await this.authService.revokeOtherSessions(caller.id, keepRefreshToken);

    const firstPassword = !credential;
    await this.audit(firstPassword ? 'auth.password_set' : 'auth.password_changed', caller.id, {
      forced: credential?.mustChange === true,
      revokedSessions,
    });
    this.logger.log(
      `Password ${firstPassword ? 'set' : 'changed'} by user ${caller.id}; ${revokedSessions} other session(s) revoked`,
    );
    return { firstPassword, revokedSessions };
  }

  /** The session signed in less than FRESH_SESSION_SECONDS ago. */
  private isFreshSession(authTime: number | undefined, now: Date): boolean {
    if (typeof authTime !== 'number') return false;
    const ageSeconds = now.getTime() / 1000 - authTime;
    return ageSeconds >= -60 && ageSeconds < FRESH_SESSION_SECONDS;
  }

  private async audit(action: string, userId: string, meta: Record<string, unknown>): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: {
          actorUserId: userId,
          action,
          targetType: 'user',
          targetId: userId,
          meta: { method: 'password', ...meta },
        },
      });
    } catch (error) {
      this.logger.error(`Audit write failed for ${action}: ${(error as Error).message}`);
    }
  }
}
