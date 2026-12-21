import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { CredentialService } from '../auth/password/credential.service';
import { initialAdminEmail, initialAdminMethod } from '../auth/password/password-config';
import { isOAuthProviderEnabled, isPasswordSignInEnabled } from '../auth/sign-in-methods';
import { AuthStatus, InitialAdminState } from './auth-status.types';

/** Identity providers that count as single sign-on. */
const SSO_PROVIDERS = ['google', 'microsoft'];

/**
 * The deployment's sign-in configuration for the Authentication admin page
 * (epic #381, AUTH.10): which methods are on and the variables that switch
 * them, user counts, and the first administrator's state. Credential counts
 * come from CredentialService, the only reader of password credentials.
 */
@Injectable()
export class AuthStatusService {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly credentials: CredentialService,
  ) {}

  async getStatus(now: Date = new Date()): Promise<AuthStatus> {
    const [total, withSso, counts, initialAdmin] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.user.count({
        where: { identities: { some: { provider: { in: SSO_PROVIDERS } } } },
      }),
      this.credentials.countSummary(now),
      this.getInitialAdmin(),
    ]);

    return {
      methods: {
        password: { enabled: isPasswordSignInEnabled(this.config), variable: 'AUTH_PASSWORD_ENABLED' },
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
