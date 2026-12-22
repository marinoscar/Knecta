import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { DEFAULT_ROLE, ROLES } from '../../common/constants/roles.constants';
import { DEFAULT_USER_SETTINGS } from '../../common/types/settings.types';
import { DatabaseSeedException } from '../../common/exceptions/database-seed.exception';
import { CredentialService, LOCAL_PROVIDER } from './credential.service';
import { PasswordPolicy } from './password-policy';
import {
  initialAdminEmail,
  initialAdminMethod,
  initialAdminPassword,
  isAnySsoProviderEnabled,
} from './password-config';
import { PasswordSignInService } from './password-sign-in.service';

export const INITIAL_ADMIN_METHODS = ['sso', 'password'] as const;

/**
 * A start-up configuration error. Its message names the variable to fix and
 * never contains a password.
 */
export class InitialAdminConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InitialAdminConfigError';
  }
}

export type InitialAdminOutcome =
  | 'sso'
  | 'already_has_password'
  | 'credential_added'
  | 'user_created';

/**
 * The first administrator (epic #381 section 3.1a), chosen by
 * INITIAL_ADMIN_AUTH:
 *
 * - `sso` (default): nothing is created; the first person who signs in with
 *   Google or Microsoft as INITIAL_ADMIN_EMAIL becomes Admin, exactly as
 *   before (AdminBootstrapService and AuthService). INITIAL_ADMIN_PASSWORD,
 *   if present, is ignored with a warning that does not print it.
 * - `password`: when INITIAL_ADMIN_EMAIL has no password yet, the user is
 *   created if missing (Admin role, settings, allowlist entry claimed,
 *   `local` identity) and given INITIAL_ADMIN_PASSWORD, marked "must change",
 *   and the `auth.password.enabled` setting is switched on (#477) so they can
 *   sign in with it.
 *   A user that exists without a password only gets the credential. An
 *   existing password is never overwritten, so a restart cannot reset it.
 *
 * A wrong combination stops the start with a message naming the variable.
 * Runs at application bootstrap (after every module, so Prisma is connected),
 * in every environment.
 */
@Injectable()
export class InitialAdminPasswordBootstrap implements OnApplicationBootstrap {
  private readonly logger = new Logger(InitialAdminPasswordBootstrap.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly credentials: CredentialService,
    private readonly policy: PasswordPolicy,
    private readonly passwordSignIn: PasswordSignInService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.run();
  }

  async run(): Promise<InitialAdminOutcome> {
    const method = initialAdminMethod(this.config);
    if (!(INITIAL_ADMIN_METHODS as readonly string[]).includes(method)) {
      throw new InitialAdminConfigError(
        `INITIAL_ADMIN_AUTH must be "sso" or "password" (got "${method.slice(0, 40)}").`,
      );
    }
    return method === 'password' ? this.runPassword() : this.runSso();
  }

  private async runSso(): Promise<InitialAdminOutcome> {
    if (initialAdminPassword(this.config) !== undefined) {
      this.logger.warn(
        'INITIAL_ADMIN_PASSWORD is set but INITIAL_ADMIN_AUTH is "sso": it is ignored. Remove it from the environment.',
      );
    }
    const email = initialAdminEmail(this.config);
    if (email && !isAnySsoProviderEnabled(this.config)) {
      // Only a problem while the first administrator does not exist yet:
      // nobody could sign in as them.
      const existing = await this.findUser(email);
      if (!existing) {
        throw new InitialAdminConfigError(
          'INITIAL_ADMIN_AUTH is "sso" but no single sign-on provider is switched on. ' +
            'Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (or MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET), ' +
            'or set INITIAL_ADMIN_AUTH=password with INITIAL_ADMIN_PASSWORD.',
        );
      }
    }
    return 'sso';
  }

  private async runPassword(): Promise<InitialAdminOutcome> {
    const email = initialAdminEmail(this.config);
    if (!email) {
      throw new InitialAdminConfigError(
        'INITIAL_ADMIN_AUTH is "password" but INITIAL_ADMIN_EMAIL is not set. Set INITIAL_ADMIN_EMAIL.',
      );
    }
    const password = initialAdminPassword(this.config);

    const existing = await this.findUser(email);
    if (existing && (await this.credentials.exists(existing.id))) {
      if (password !== undefined) {
        this.logger.warn(
          'The first administrator already has a password: INITIAL_ADMIN_PASSWORD is ignored. Remove it from the environment.',
        );
      }
      return 'already_has_password';
    }

    if (password === undefined) {
      throw new InitialAdminConfigError(
        'INITIAL_ADMIN_AUTH is "password" but INITIAL_ADMIN_PASSWORD is not set, and the first administrator ' +
          'has no password yet. Set INITIAL_ADMIN_PASSWORD.',
      );
    }
    const check = await this.policy.check(password, email);
    if (!check.ok) {
      throw new InitialAdminConfigError(
        `INITIAL_ADMIN_PASSWORD does not meet the password policy (${check.failures.join(', ')}; ` +
          `at least ${check.minLength} and at most 128 characters, not a common password, not the email). ` +
          'Choose another INITIAL_ADMIN_PASSWORD.',
      );
    }

    if (existing) {
      const created = await this.credentials.createIfAbsent(existing, password, {
        mustChange: true,
        setById: null,
      });
      if (!created) return 'already_has_password';
      await this.audit(existing.id, false);
      await this.switchPasswordSignInOn();
      this.logger.log(`First administrator ${existing.id}: password added (must change at first sign-in)`);
      return 'credential_added';
    }

    const userId = await this.createAdministrator(email, password);
    await this.audit(userId, true);
    await this.switchPasswordSignInOn();
    this.logger.log(`First administrator ${userId} created with a password (must change at first sign-in)`);
    return 'user_created';
  }

  /**
   * The first administrator was given a password, so they must be able to
   * use it (#477): switch the `auth.password.enabled` setting on (audited
   * `auth.password_sign_in_switched`, actor system).
   */
  private async switchPasswordSignInOn(): Promise<void> {
    const { changed } = await this.passwordSignIn.setSetting(true, null);
    if (changed) {
      this.logger.log('Email and password sign-in switched on for the first administrator');
    }
  }

  private findUser(email: string) {
    return this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true, email: true },
    });
  }

  private async createAdministrator(email: string, password: string): Promise<string> {
    const defaultRole = await this.prisma.role.findUnique({ where: { name: DEFAULT_ROLE } });
    const adminRole = await this.prisma.role.findUnique({ where: { name: ROLES.ADMIN } });
    if (!defaultRole) throw new DatabaseSeedException(`Role "${DEFAULT_ROLE}"`, 'npm run prisma:seed');
    if (!adminRole) throw new DatabaseSeedException(`Role "${ROLES.ADMIN}"`, 'npm run prisma:seed');

    return this.prisma.$transaction(async (tx) => {
      const roleIds = [...new Set([defaultRole.id, adminRole.id])];
      const user = await tx.user.create({
        data: {
          email,
          isActive: true,
          // The default role and Admin, as a first single-sign-on administrator gets.
          userRoles: { create: roleIds.map((roleId) => ({ roleId })) },
          userSettings: { create: { value: DEFAULT_USER_SETTINGS as any } },
        },
        select: { id: true, email: true },
      });
      const now = new Date();
      await tx.allowedEmail.upsert({
        where: { email },
        create: {
          email,
          claimedById: user.id,
          claimedAt: now,
          notes: 'First administrator (INITIAL_ADMIN_AUTH=password)',
        },
        update: { claimedById: user.id, claimedAt: now },
      });
      // Also creates the `local` identity.
      await this.credentials.createIfAbsent(user, password, { mustChange: true, setById: null }, tx);
      return user.id;
    });
  }

  private async audit(userId: string, userCreated: boolean): Promise<void> {
    await this.prisma.auditEvent.create({
      data: {
        actorUserId: null,
        action: 'auth.initial_admin_created',
        targetType: 'user',
        targetId: userId,
        meta: { method: 'password', provider: LOCAL_PROVIDER, userCreated },
      },
    });
  }
}
