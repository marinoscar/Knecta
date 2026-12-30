import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { AllowlistService } from '../../allowlist/allowlist.service';
import { AuthService, FullTokenResponse } from '../auth.service';
import { CredentialService } from './credential.service';
import { PasswordHasher } from './password-hasher';
import { PasswordSettingsService } from './password-settings.service';
import { UnknownLoginAttempts } from './login-attempts';
import { isLocked, retryAfterSeconds } from './lockout';
import { initialAdminEmail } from './password-config';

/** Why a sign-in failed: audit meta only, never shown to the caller. */
export type PasswordLoginFailureReason =
  | 'unknown_email'
  | 'not_allowlisted'
  | 'disabled'
  | 'no_password'
  | 'wrong_password';

export interface PasswordLoginResult extends FullTokenResponse {
  passwordChangeRequired: boolean;
}

export const INVALID_CREDENTIALS_MESSAGE = 'The email or password is not correct.';
export const ACCOUNT_LOCKED_MESSAGE = 'Too many attempts. Try again later, or ask an administrator.';

/** The one 401 every failed sign-in gets (epic #381 section 3.4). */
export function invalidCredentials(): UnauthorizedException {
  return new UnauthorizedException({
    code: 'INVALID_CREDENTIALS',
    message: INVALID_CREDENTIALS_MESSAGE,
  });
}

export function accountLocked(lockedUntil: Date, now: Date): HttpException {
  return new HttpException(
    {
      code: 'ACCOUNT_LOCKED',
      message: ACCOUNT_LOCKED_MESSAGE,
      details: { retryAfterSeconds: retryAfterSeconds(lockedUntil, now) },
    },
    HttpStatus.LOCKED,
  );
}

/** Stands for "no user" in the credential read, so that every email pays for it. */
const NO_USER_ID = '00000000-0000-0000-0000-000000000000';

const USER_WITH_ROLES = {
  userRoles: {
    include: {
      role: {
        include: {
          rolePermissions: { include: { permission: true } },
        },
      },
    },
  },
} as const;

/**
 * Email and password sign-in (AUTH.4). Checks, in order: lock, allowlist,
 * user active, credential exists, password. The rate limit per address runs
 * before it, in `LoginRateLimitGuard`. Every failure is the same 401
 * INVALID_CREDENTIALS, and every path that reaches the password check runs
 * one Argon2 verification (a dummy one when there is no hash), so neither
 * the answer nor its timing reveals whether an account exists. A lock is a
 * 423 for known and unknown emails alike. The lock and the count are in
 * PostgreSQL for both, so they hold across API processes (#1406), and both
 * paths read and write about the same amount there.
 *
 * Never logs or audits the password, the hash or the email: logs and audit
 * meta hold the user id (when there is one) and a reason code.
 */
@Injectable()
export class PasswordLoginService {
  private readonly logger = new Logger(PasswordLoginService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly allowlist: AllowlistService,
    private readonly authService: AuthService,
    private readonly credentials: CredentialService,
    private readonly hasher: PasswordHasher,
    private readonly settings: PasswordSettingsService,
    private readonly unknownAttempts: UnknownLoginAttempts,
  ) {}

  async login(rawEmail: string, password: string): Promise<PasswordLoginResult> {
    const email = rawEmail.trim().toLowerCase();
    const now = new Date();
    const settings = await this.settings.get();

    // Case-insensitive: accounts created by single sign-on keep the email as
    // the provider sent it.
    const user = await this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      include: USER_WITH_ROLES,
    });
    // Both reads run for every email, known or not, so both cost the same.
    const credential = await this.credentials.getForVerification(user?.id ?? NO_USER_ID);
    const unknown = await this.unknownAttempts.get(email);
    const allowed = await this.isAllowed(email);

    // 1. Lock: a credential row for a user with a password, the row of the
    //    unknown emails for every other one (same threshold and duration).
    const lockState = credential ?? unknown;
    if (lockState && isLocked(lockState, now)) {
      throw accountLocked(lockState.lockedUntil!, now);
    }

    // The password check always runs (dummy hash when there is none), before
    // the decisions below, so every failure costs the same time.
    const passwordMatches = await this.hasher.verify(credential?.passwordHash ?? null, password);

    // 2-5. Allowlist, active, credential exists, password.
    let reason: PasswordLoginFailureReason | null = null;
    if (!user) {
      reason = 'unknown_email';
    } else if (!allowed) {
      reason = 'not_allowlisted';
    } else if (!user.isActive) {
      reason = 'disabled';
    } else if (!credential) {
      reason = 'no_password';
    } else if (!passwordMatches) {
      reason = 'wrong_password';
    }

    if (reason) {
      await this.recordFailure(email, user?.id ?? null, credential, reason, settings, now);
      throw invalidCredentials();
    }

    // Success.
    await this.credentials.recordSuccess(credential!, password);
    const passwordChangeRequired = credential!.mustChange;
    const tokens = await this.authService.generateFullTokens(user!, { passwordChangeRequired });
    await this.audit('auth.password_login_succeeded', user!.id, { passwordChangeRequired });
    this.logger.log(`Password sign-in succeeded for user ${user!.id}`);
    return { ...tokens, passwordChangeRequired };
  }

  private async isAllowed(email: string): Promise<boolean> {
    if (email === initialAdminEmail(this.config)) return true;
    return this.allowlist.isEmailAllowed(email);
  }

  private async recordFailure(
    email: string,
    userId: string | null,
    credential: Awaited<ReturnType<CredentialService['getForVerification']>>,
    reason: PasswordLoginFailureReason,
    settings: Awaited<ReturnType<PasswordSettingsService['get']>>,
    now: Date,
  ): Promise<void> {
    let lockedNow: boolean;
    let failedAttempts: number;
    if (credential) {
      const result = await this.credentials.recordFailure(credential, settings, now);
      lockedNow = result.lockedNow;
      failedAttempts = result.failedAttempts;
    } else {
      const result = await this.unknownAttempts.recordFailure(email, settings, now);
      lockedNow = result.lockedNow;
      failedAttempts = result.state.failedAttempts;
    }

    await this.audit('auth.password_login_failed', userId, { reason, failedAttempts });
    this.logger.warn(`Password sign-in failed (${reason}) for user ${userId ?? 'unknown'}`);
    if (lockedNow) {
      await this.audit('auth.password_locked', userId, {
        lockoutMinutes: settings.lockoutMinutes,
        threshold: settings.lockoutThreshold,
      });
      this.logger.warn(`Password sign-in locked for user ${userId ?? 'unknown'}`);
    }
  }

  /**
   * Audit row with ids and codes only. An email without a user has no id:
   * the row targets "unknown" and carries no email.
   */
  private async audit(action: string, userId: string | null, meta: Record<string, unknown>): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: {
          actorUserId: userId,
          action,
          targetType: 'user',
          targetId: userId ?? 'unknown',
          meta: { method: 'password', ...meta },
        },
      });
    } catch (error) {
      // Never let an audit write turn a sign-in answer into a 500.
      this.logger.error(`Audit write failed for ${action}: ${(error as Error).message}`);
    }
  }
}
