import { ConflictException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { LOCAL_PROVIDER } from '../auth/password/credential.service';
import { PasswordSignInService } from '../auth/password/password-sign-in.service';
import { isSuperAdmin, SUPER_ADMIN_REQUIRED } from '../auth/super-admin';
import { RequestUser } from '../auth/interfaces/authenticated-user.interface';

export const NO_OTHER_SIGN_IN_METHOD = 'NO_OTHER_SIGN_IN_METHOD';
export const WOULD_LOCK_OUT_SUPER_ADMIN = 'WOULD_LOCK_OUT_SUPER_ADMIN';

export interface PasswordSignInSwitchResult {
  /** The stored setting after the change. */
  enabled: boolean;
  /** Effective state: the setting, or forced on without single sign-on. */
  effective: boolean;
  /** No single sign-on provider is configured. */
  forced: boolean;
}

/**
 * `PUT /api/admin/auth/password-sign-in` (#477): the super administrator
 * switches email and password sign-in. Turning it off is refused when it
 * would leave nobody a way in: no single sign-on provider (409
 * NO_OTHER_SIGN_IN_METHOD), or the super administrator has no single sign-on
 * identity (409 WOULD_LOCK_OUT_SUPER_ADMIN). Existing sessions are kept.
 */
@Injectable()
export class PasswordSignInSwitchService {
  private readonly logger = new Logger(PasswordSignInSwitchService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly passwordSignIn: PasswordSignInService,
  ) {}

  async switch(
    caller: Pick<RequestUser, 'id' | 'email' | 'isActive' | 'roles'>,
    enabled: boolean,
  ): Promise<PasswordSignInSwitchResult> {
    if (!isSuperAdmin(caller, this.config)) {
      throw new ForbiddenException({
        code: SUPER_ADMIN_REQUIRED,
        message: 'Only the first administrator (INITIAL_ADMIN_EMAIL) can switch email and password sign-in.',
      });
    }

    const forced = this.passwordSignIn.isForced();
    if (!enabled) {
      if (forced) {
        throw new ConflictException({
          code: NO_OTHER_SIGN_IN_METHOD,
          message:
            'Email and password sign-in cannot be turned off: no single sign-on provider is configured, ' +
            'so nobody could sign in.',
        });
      }
      const ssoIdentities = await this.prisma.userIdentity.count({
        where: { userId: caller.id, provider: { not: LOCAL_PROVIDER } },
      });
      if (ssoIdentities === 0) {
        throw new ConflictException({
          code: WOULD_LOCK_OUT_SUPER_ADMIN,
          message:
            'Email and password sign-in cannot be turned off: you have no single sign-on identity and ' +
            'could not sign in again. Sign in once with Google or Microsoft first.',
        });
      }
    }

    const { changed } = await this.passwordSignIn.setSetting(enabled, caller.id);
    if (changed) {
      this.logger.log(`Password sign-in setting switched ${enabled ? 'on' : 'off'} by user ${caller.id}`);
    }
    return { enabled, effective: enabled || forced, forced };
  }
}
