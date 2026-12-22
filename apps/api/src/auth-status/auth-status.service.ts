import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { CredentialService } from '../auth/password/credential.service';
import { initialAdminEmail, initialAdminMethod } from '../auth/password/password-config';
import { PasswordSignInService } from '../auth/password/password-sign-in.service';
import { isOAuthProviderEnabled } from '../auth/sign-in-methods';
import { isSuperAdmin } from '../auth/super-admin';
import { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { AuthStatus, InitialAdminState } from './auth-status.types';

/** Identity providers that count as single sign-on. */
const SSO_PROVIDERS = ['google', 'microsoft'];

/**
 * The deployment's sign-in configuration for the Authentication admin page
 * (epic #381, AUTH.10): which methods are on (single sign-on by variables,
 * email and password by a setting, #477), user counts, and the first
 * administrator's state. Credential counts
 * come from CredentialService, the only reader of password credentials.
 */
@Injectable()
export class AuthStatusService {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly credentials: CredentialService,
    private readonly passwordSignIn: PasswordSignInService,
  ) {}

  /**
   * @param caller the signed-in user; `methods.password.canSwitch` is true
   * only when they are the super administrator (#477).
   */
  async getStatus(
    caller?: Pick<RequestUser, 'email' | 'isActive' | 'roles'>,
    now: Date = new Date(),
  ): Promise<AuthStatus> {
    const [total, withSso, counts, initialAdmin, password] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.user.count({
        where: { identities: { some: { provider: { in: SSO_PROVIDERS } } } },
      }),
      this.credentials.countSummary(now),
      this.getInitialAdmin(),
      this.passwordSignIn.getState(),
    ]);

    return {
      methods: {
        password: {
          enabled: password.enabled,
          setting: password.setting,
          forced: password.forced,
          canSwitch: caller ? isSuperAdmin(caller, this.config) : false,
        },
        google: {
          enabled: isOAuthProviderEnabled(this.config, 'google'),
          variable: 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET',
        },
        microsoft: {
          enabled: isOAuthProviderEnabled(this.config, 'microsoft'),
          variable: 'MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET',
        },
      },
      users: {
        total,
        withPassword: counts.withPassword,
        withSso,
        locked: counts.locked,
        mustChange: counts.mustChange,
        passwordOnly: counts.passwordOnly,
      },
      initialAdmin,
    };
  }

  private async getInitialAdmin(): Promise<AuthStatus['initialAdmin']> {
    const email = initialAdminEmail(this.config) ?? null;
    const method = initialAdminMethod(this.config) === 'password' ? 'password' : 'sso';
    let state: InitialAdminState = 'not_created';
    if (email) {
      const user = await this.prisma.user.findFirst({
        where: { email: { equals: email, mode: 'insensitive' } },
        select: { id: true },
      });
      if (user) {
        const credential = await this.credentials.getStatus(user.id);
        state = credential?.mustChange ? 'temporary_password' : 'set_up';
      }
    }
    return { email, method, state };
  }
}
