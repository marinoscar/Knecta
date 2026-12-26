import {
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes } from 'crypto';
import { DeviceCodeStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AdminBootstrapService } from '../common/services/admin-bootstrap.service';
import { AllowlistService } from '../allowlist/allowlist.service';
import { DatabaseSeedException } from '../common/exceptions/database-seed.exception';
import { DEFAULT_ROLE } from '../common/constants/roles.constants';
import { DEFAULT_USER_SETTINGS } from '../common/types/settings.types';
import { GoogleProfile } from './strategies/google.strategy';
import { JwtPayload } from './strategies/jwt.strategy';
import { AuthenticatedUser } from './interfaces/authenticated-user.interface';
import { TokenResponseDto } from './dto/auth-user.dto';
import { AuthProviderDto } from './dto/auth-provider.dto';
import { CredentialService } from './password/credential.service';
import { PasswordSignInService } from './password/password-sign-in.service';
import { isSuperAdmin } from './super-admin';
import {
  OAUTH_PROVIDERS,
  isOAuthProviderEnabled,
} from './sign-in-methods';
import { isValidTimeZone } from '../common/time/time-zone';

/** A user with roles and permissions, the shape the token code expects. */
const USER_WITH_ROLE_PERMISSIONS = {
  userRoles: {
    include: {
      role: {
        include: {
          rolePermissions: {
            include: {
              permission: true,
            },
          },
        },
      },
    },
  },
} satisfies Prisma.UserInclude;

export interface FullTokenResponse {
  accessToken: string;
  expiresIn: number;
  refreshToken?: string; // Only returned on initial auth, not refresh
}

/** Options of a new session's access token. */
export interface AccessTokenOptions {
  /**
   * The user must choose a new password first: the access token carries
   * `pcr: true` and is limited to the change route (AUTH.6 enforces it).
   */
  passwordChangeRequired?: boolean;
  /**
   * When the session signed in; becomes the token's `auth_time`. A new
   * session uses now; a refresh keeps the session's original sign-in time.
   */
  authTime?: Date;
}

/** The sign-in methods, password status and sessions of `GET /api/auth/me`. */
export interface SignInMethodDto {
  provider: string;
  email: string | null;
  linkedAt: Date;
}

export interface OAuthProfile {
  provider: string;
  id: string;
  email: string;
  displayName: string;
  picture?: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly adminBootstrapService: AdminBootstrapService,
    private readonly allowlistService: AllowlistService,
    // Optional so unit-test modules without the password providers compile;
    // without it a refreshed token never carries `pcr`.
    @Optional() private readonly credentialService?: CredentialService,
    // Optional for the same reason; without it password sign-in reads as off.
    @Optional() private readonly passwordSignIn?: PasswordSignInService,
  ) {}

  /**
   * Handles Google OAuth login
   * Creates or updates user, links identity, checks admin bootstrap
   */
  async handleGoogleLogin(
    profile: GoogleProfile,
  ): Promise<FullTokenResponse> {
    return this.handleOAuthLogin({
      provider: 'google',
      id: profile.id,
      email: profile.email,
      displayName: profile.displayName,
      picture: profile.picture,
    });
  }

  /**
   * Handles Microsoft OAuth login
   * Creates or updates user, links identity, checks admin bootstrap
   */
  async handleMicrosoftLogin(profile: {
    id: string;
    email: string;
    displayName: string;
    picture?: string;
  }): Promise<FullTokenResponse> {
    return this.handleOAuthLogin({
      provider: 'microsoft',
      id: profile.id,
      email: profile.email,
      displayName: profile.displayName,
      picture: profile.picture,
    });
  }

  /**
   * Handles OAuth login for any provider
   * Creates or updates user, links identity, checks admin bootstrap
   */
  private async handleOAuthLogin(
    profile: OAuthProfile,
  ): Promise<FullTokenResponse> {
    this.logger.log(`${profile.provider} login attempt for email: ${profile.email}`);

    // Check allowlist before any user lookup/creation
    const email = profile.email.toLowerCase();
    const isAllowed = await this.allowlistService.isEmailAllowed(email);
    const isInitialAdmin = this.isInitialAdminEmail(email);

    if (!isAllowed && !isInitialAdmin) {
      this.logger.warn(`Login denied - email not in allowlist: ${email}`);
      throw new ForbiddenException(
        'Your email is not authorized to access this application. Please contact an administrator.',
      );
    }

    // Check if identity already exists
    let identity = await this.prisma.userIdentity.findUnique({
      where: {
        provider_providerSubject: {
          provider: profile.provider,
          providerSubject: profile.id,
        },
      },
      include: {
        user: {
          include: {
            userRoles: {
              include: {
                role: {
                  include: {
                    rolePermissions: {
                      include: {
                        permission: true,
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    let user = identity?.user || null;

    if (!user) {
      // Check if user exists by email (identity linking case)
      const existingUser = await this.prisma.user.findUnique({
        where: { email: profile.email },
        include: {
          userRoles: {
            include: {
              role: {
                include: {
                  rolePermissions: {
                    include: {
                      permission: true,
                    },
                  },
                },
              },
            },
          },
        },
      });

      if (existingUser) {
        // Link new identity to existing user
        this.logger.log(
          `Linking ${profile.provider} identity to existing user: ${existingUser.email}`,
        );
        await this.prisma.userIdentity.create({
          data: {
            userId: existingUser.id,
            provider: profile.provider,
            providerSubject: profile.id,
            providerEmail: profile.email,
          },
        });
        user = existingUser;
      } else {
        // Create new user with identity
        this.logger.log(`Creating new user: ${profile.email}`);
        user = await this.createNewUser(profile);

        // Mark email as claimed in allowlist
        await this.allowlistService.markEmailClaimed(email, user.id);
      }
    }

    // Update provider profile information (don't overwrite user overrides)
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        providerDisplayName: profile.displayName,
        providerProfileImageUrl: profile.picture || null,
      },
    });

    // Check if user is disabled
    if (!user.isActive) {
      this.logger.warn(`Login attempt by disabled user: ${user.email}`);
      throw new ForbiddenException('User account is disabled');
    }

    // Generate JWT tokens. A user whose password must change gets the
    // limited session here too: "must change" means nothing else until then
    // (generateFullTokens checks the "must change" mark itself.)
    const tokens = await this.generateFullTokens(user);

    this.logger.log(`Login successful for user: ${user.email}`);
    return tokens;
  }

  /**
   * Creates a new user at first single sign-on: the invited role of the
   * allowlist entry (AUTH.5), else the default role; default settings; the
   * provider identity. INITIAL_ADMIN_EMAIL still becomes Admin (bootstrap).
   */
  private async createNewUser(profile: OAuthProfile) {
    // Check if this should be the initial admin
    const shouldGrantAdmin =
      await this.adminBootstrapService.shouldGrantAdminRole(profile.email);

    const role = await this.resolveFirstSignInRole(profile.email);

    // Create user with identity, role, and settings in transaction
    const user = await this.prisma.$transaction(async (tx) => {
      const newUser = await this.createUserInTransaction(tx, {
        email: profile.email,
        roleId: role.id,
        providerDisplayName: profile.displayName,
        providerProfileImageUrl: profile.picture || null,
        identity: {
          provider: profile.provider,
          providerSubject: profile.id,
          providerEmail: profile.email,
        },
      });

      // Grant admin role if applicable
      if (shouldGrantAdmin) {
        // Get admin role and assign within transaction
        const adminRole = await tx.role.findUnique({
          where: { name: 'admin' },
        });

        if (!adminRole) {
          this.logger.error(
            'CRITICAL: Admin role not found in database. Database seeds have not been run.',
          );
          throw new DatabaseSeedException('Role "admin"', 'npm run prisma:seed');
        }

        await tx.userRole.upsert({
          where: {
            userId_roleId: {
              userId: newUser.id,
              roleId: adminRole.id,
            },
          },
          update: {},
          create: {
            userId: newUser.id,
            roleId: adminRole.id,
          },
        });
        this.logger.log(`Admin role assigned to user: ${newUser.id}`);

        // Reload user with admin role included
        const userWithAdmin = await tx.user.findUnique({
          where: { id: newUser.id },
          include: USER_WITH_ROLE_PERMISSIONS,
        });

        return userWithAdmin!;
      }

      return newUser;
    });

    this.logger.log(`User created successfully: ${user.id}`);
    return user;
  }

  /**
   * The role of a user created at first sign-in: the allowlist entry's
   * invited role when it names a role that exists (an invitation, AUTH.5),
   * else the default role. Entries added through the allowlist routes carry
   * no invited role and keep meaning "default role".
   */
  private async resolveFirstSignInRole(email: string) {
    const invitedRoleName = await this.allowlistService.getInvitedRole(email);
    if (invitedRoleName && invitedRoleName !== DEFAULT_ROLE) {
      const invitedRole = await this.prisma.role.findUnique({
        where: { name: invitedRoleName },
        include: { rolePermissions: { include: { permission: true } } },
      });
      if (invitedRole) return invitedRole;
      this.logger.warn(
        `Invited role "${invitedRoleName}" not found; the default role "${DEFAULT_ROLE}" is used`,
      );
    }

    const defaultRole = await this.prisma.role.findUnique({
      where: { name: DEFAULT_ROLE },
      include: {
        rolePermissions: {
          include: {
            permission: true,
          },
        },
      },
    });

    if (!defaultRole) {
      this.logger.error(
        `CRITICAL: Default role "${DEFAULT_ROLE}" not found in database. ` +
          'Database seeds have not been run. Cannot create new users.',
      );
      throw new DatabaseSeedException(
        `Role "${DEFAULT_ROLE}"`,
        'npm run prisma:seed',
      );
    }
    return defaultRole;
  }

  /**
   * Creates a user with one role inside `tx`: the path an administrator's
   * "add user" (AUTH.5) shares with the first single sign-on. Default
   * settings, active, no identity (the caller adds the `local` identity with
   * the credential). Returns null when the role does not exist.
   */
  async createUserWithRole(
    tx: Prisma.TransactionClient,
    input: { email: string; roleName: string },
  ) {
    const role = await tx.role.findUnique({ where: { name: input.roleName } });
    if (!role) return null;
    return this.createUserInTransaction(tx, { email: input.email, roleId: role.id });
  }

  /** The user row, its role, its default settings and, when given, an identity. */
  private async createUserInTransaction(
    tx: Prisma.TransactionClient,
    input: {
      email: string;
      roleId: string;
      providerDisplayName?: string | null;
      providerProfileImageUrl?: string | null;
      identity?: { provider: string; providerSubject: string; providerEmail: string };
    },
  ) {
    return tx.user.create({
      data: {
        email: input.email,
        providerDisplayName: input.providerDisplayName ?? null,
        providerProfileImageUrl: input.providerProfileImageUrl ?? null,
        isActive: true,
        // Create identity
        ...(input.identity ? { identities: { create: input.identity } } : {}),
        // Assign the role
        userRoles: {
          create: {
            roleId: input.roleId,
          },
        },
        // Create default user settings
        userSettings: {
          create: {
            value: DEFAULT_USER_SETTINGS as any,
          },
        },
      },
      include: USER_WITH_ROLE_PERMISSIONS,
    });
  }

  /**
   * Generates JWT access token for authenticated user
   */
  async generateTokens(user: {
    id: string;
    email: string;
    userRoles: Array<{ role: { name: string } }>;
  }): Promise<TokenResponseDto> {
    const roles = user.userRoles.map((ur) => ur.role.name);

    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      roles,
    };

    const accessTtlMinutes = this.configService.get<number>(
      'jwt.accessTtlMinutes',
      15,
    );

    const accessToken = await this.jwtService.signAsync(payload, {
      expiresIn: `${accessTtlMinutes}m`,
    });

    return {
      accessToken,
      expiresIn: accessTtlMinutes * 60, // Convert to seconds
    };
  }

  /**
   * Generate both access and refresh tokens
   */
  async generateFullTokens(
    user: {
      id: string;
      email: string;
      userRoles: Array<{ role: { name: string } }>;
    },
    options: AccessTokenOptions = {},
    deviceCodeId?: string,
  ): Promise<FullTokenResponse> {
    // A new session: its sign-in time is now, stored on the refresh token row
    // (created_at) and carried in the access token (auth_time).
    const authTime = options.authTime ?? new Date();
    // Callers that do not say (device code) get the limited token whenever
    // the password is marked "must change".
    const passwordChangeRequired =
      options.passwordChangeRequired ?? (await this.mustChangePassword(user.id));
    const accessToken = this.generateAccessToken(user, { ...options, passwordChangeRequired, authTime });
    // `deviceCodeId` links the session to the device code it was issued for,
    // so that revoking the device session can revoke its tokens (#783).
    const refreshToken = await this.createRefreshToken(user.id, authTime, deviceCodeId);

    return {
      accessToken: accessToken.token,
      expiresIn: accessToken.expiresIn,
      refreshToken,
    };
  }

  /**
   * Generate access token only
   */
  private generateAccessToken(
    user: {
      id: string;
      email: string;
      userRoles: Array<{ role: { name: string } }>;
    },
    options: AccessTokenOptions = {},
  ) {
    const roles = user.userRoles.map((ur) => ur.role.name);

    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      roles,
    };
    if (options.passwordChangeRequired) {
      payload.pcr = true;
    }
    if (options.authTime) {
      payload.auth_time = Math.floor(options.authTime.getTime() / 1000);
    }

    const accessTtlMinutes = this.configService.get<number>(
      'jwt.accessTtlMinutes',
      15,
    );

    return {
      token: this.jwtService.sign(payload),
      expiresIn: accessTtlMinutes * 60,
    };
  }

  /**
   * Create a new refresh token. `sessionStartedAt` is stored as the row's
   * `created_at`: the session's sign-in time, which a rotation copies to the
   * next row so that it survives refresh (AUTH.6, fresh-session rule).
   * `deviceCodeId` is the device session the token belongs to; a rotation
   * copies it too.
   */
  private async createRefreshToken(
    userId: string,
    sessionStartedAt?: Date,
    deviceCodeId?: string | null,
  ): Promise<string> {
    const refreshTtlDays = this.configService.get<number>(
      'jwt.refreshTtlDays',
      14,
    );
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + refreshTtlDays);

    // Generate random token
    const token = randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(token);

    // Store hashed token in database
    await this.prisma.refreshToken.create({
      data: {
        userId,
        tokenHash,
        expiresAt,
        ...(sessionStartedAt ? { createdAt: sessionStartedAt } : {}),
        ...(deviceCodeId ? { deviceCodeId } : {}),
      },
    });

    this.logger.debug(`Created refresh token for user: ${userId}`);

    return token;
  }

  /**
   * Refresh access token using refresh token
   */
  async refreshAccessToken(refreshToken: string): Promise<FullTokenResponse> {
    const tokenHash = this.hashToken(refreshToken);

    // Find valid refresh token
    const storedToken = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: {
        user: {
          include: {
            userRoles: {
              include: { role: true },
            },
          },
        },
        deviceCode: { select: { status: true } },
      },
    });

    if (!storedToken) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    // Check if revoked
    if (storedToken.revokedAt) {
      // A token of a device session that its owner revoked (the device code is
      // `denied`): every token of that session is already revoked, so this is
      // the cut-off device asking again, not a sign that another session was
      // stolen. It fails without signing the user out everywhere.
      if (storedToken.deviceCodeId && storedToken.deviceCode?.status === DeviceCodeStatus.denied) {
        this.logger.warn(
          `Refresh refused for revoked device session ${storedToken.deviceCodeId} of user: ${storedToken.userId}`,
        );
        throw new UnauthorizedException('Refresh token has been revoked');
      }
      // Potential token reuse attack - revoke all tokens for user
      await this.revokeAllUserTokens(storedToken.userId);
      this.logger.warn(
        `Refresh token reuse detected for user: ${storedToken.userId}`,
      );
      throw new UnauthorizedException('Refresh token has been revoked');
    }

    // A live token of a revoked device session (a rotation that raced the
    // revocation) is refused and revoked, never rotated.
    if (storedToken.deviceCodeId && storedToken.deviceCode?.status === DeviceCodeStatus.denied) {
      await this.prisma.refreshToken.update({
        where: { id: storedToken.id },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException('Refresh token has been revoked');
    }

    // Check if expired
    if (storedToken.expiresAt < new Date()) {
      throw new UnauthorizedException('Refresh token has expired');
    }

    // Check if user is active
    if (!storedToken.user.isActive) {
      throw new UnauthorizedException('User account is deactivated');
    }

    // Rotate token - revoke old one, create new one
    await this.prisma.refreshToken.update({
      where: { id: storedToken.id },
      data: { revokedAt: new Date() },
    });

    // Generate new tokens
    // The new row keeps the session's sign-in time (created_at), and so does
    // the access token (auth_time).
    const authTime = storedToken.createdAt ?? new Date();
    const newRefreshToken = await this.createRefreshToken(
      storedToken.userId,
      authTime,
      storedToken.deviceCodeId,
    );
    // A user who still must change the password keeps the limited token.
    const passwordChangeRequired = await this.mustChangePassword(storedToken.userId);
    const accessToken = this.generateAccessToken(storedToken.user, { passwordChangeRequired, authTime });

    return {
      accessToken: accessToken.token,
      expiresIn: accessToken.expiresIn,
      refreshToken: newRefreshToken,
    };
  }

  /**
   * Logout - revoke refresh token
   */
  async logout(userId: string, refreshToken?: string): Promise<void> {
    if (refreshToken) {
      // Revoke specific token
      const tokenHash = this.hashToken(refreshToken);
      await this.prisma.refreshToken.updateMany({
        where: { tokenHash, userId },
        data: { revokedAt: new Date() },
      });
    } else {
      // Revoke all tokens for user
      await this.revokeAllUserTokens(userId);
    }

    this.logger.log(`User logged out: ${userId}`);
  }

  /**
   * Revoke all refresh tokens for a user
   */
  async revokeAllUserTokens(userId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: {
        userId,
        revokedAt: null,
      },
      data: { revokedAt: new Date() },
    });
  }

  /**
   * Revokes every live refresh token of the user except the one presented
   * (the caller's session, from the refresh cookie). Without one, all are
   * revoked. Returns how many were revoked.
   */
  async revokeOtherSessions(userId: string, keepRefreshToken?: string): Promise<number> {
    const where: { userId: string; revokedAt: null; NOT?: { tokenHash: string } } = {
      userId,
      revokedAt: null,
    };
    if (keepRefreshToken) {
      where.NOT = { tokenHash: this.hashToken(keepRefreshToken) };
    }
    const result = await this.prisma.refreshToken.updateMany({
      where,
      data: { revokedAt: new Date() },
    });
    return result.count;
  }

  /** Audit row with ids and counts only; a failed write never fails the request. */
  async recordAudit(action: string, userId: string, meta: Record<string, unknown>): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: { actorUserId: userId, action, targetType: 'user', targetId: userId, meta: meta as any },
      });
    } catch (error) {
      this.logger.error(`Audit write failed for ${action}: ${(error as Error).message}`);
    }
  }

  /** Live sessions: refresh tokens neither revoked nor expired. */
  async countActiveSessions(userId: string): Promise<number> {
    return this.prisma.refreshToken.count({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    });
  }

  /**
   * Clean up expired tokens (run periodically)
   */
  async cleanupExpiredTokens(): Promise<number> {
    const result = await this.prisma.refreshToken.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: new Date() } },
          { revokedAt: { not: null } },
        ],
      },
    });

    this.logger.log(`Cleaned up ${result.count} expired/revoked tokens`);
    return result.count;
  }

  /**
   * Hash token for storage
   */
  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  /**
   * Validates JWT payload and returns user with roles and permissions
   */
  async validateJwtPayload(payload: JwtPayload): Promise<AuthenticatedUser | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: {
        userRoles: {
          include: {
            role: {
              include: {
                rolePermissions: {
                  include: {
                    permission: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!user || !user.isActive) {
      return null;
    }

    return user;
  }

  /**
   * Returns list of enabled OAuth providers
   */
  async getEnabledProviders(): Promise<AuthProviderDto[]> {
    return OAUTH_PROVIDERS.filter((p) =>
      isOAuthProviderEnabled(this.configService, p.name),
    ).map((p) => ({ name: p.name, enabled: true }));
  }

  /**
   * The password is marked "must change" and password sign-in is effectively
   * on (#477). While it is off the mark is ignored: the change route answers
   * 404, so a `pcr` session would be stuck.
   */
  private async mustChangePassword(userId: string): Promise<boolean> {
    if (!this.credentialService) return false;
    if (!(await this.credentialService.mustChange(userId))) return false;
    return this.passwordSignIn ? this.passwordSignIn.isEnabled() : true;
  }

  /**
   * Whether email and password sign-in is on (#477): the
   * `auth.password.enabled` setting, or forced on without single sign-on.
   */
  async isPasswordEnabled(): Promise<boolean> {
    return this.passwordSignIn ? this.passwordSignIn.isEnabled() : false;
  }

  /**
   * Returns current user details with computed display name and image
   */
  async getCurrentUser(userId: string, options: { passwordChangeRequired?: boolean } = {}) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        userSettings: { select: { value: true } },
        identities: {
          select: { provider: true, providerEmail: true, createdAt: true },
          orderBy: { createdAt: 'asc' },
        },
        userRoles: {
          include: {
            role: {
              include: {
                rolePermissions: {
                  include: {
                    permission: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    // Compute display name (override takes precedence)
    const displayName = user.displayName || user.providerDisplayName || null;

    // Compute profile image URL (override takes precedence)
    const profileImageUrl =
      user.profileImageUrl || user.providerProfileImageUrl || null;

    // Extract roles
    const roles = user.userRoles.map((ur) => ({
      name: ur.role.name,
    }));

    // Aggregate permissions
    const permissionsSet = new Set<string>();
    user.userRoles.forEach((ur) => {
      ur.role.rolePermissions.forEach((rp) => {
        permissionsSet.add(rp.permission.name);
      });
    });
    const permissions = Array.from(permissionsSet);

    // How the user signs in (AUTH.6). Never a hash: only the status.
    const signInMethods: SignInMethodDto[] = (user.identities ?? []).map((identity) => ({
      provider: identity.provider,
      email: identity.providerEmail ?? null,
      linkedAt: identity.createdAt,
    }));
    const status = this.credentialService
      ? await this.credentialService.getStatus(user.id)
      : null;
    const activeSessions = await this.countActiveSessions(user.id);

    // The saved zone (TZ.1); a stored value that is not a zone counts as none
    const storedZone = (user.userSettings?.value as { timeZone?: string } | null | undefined)?.timeZone;
    const timeZone = storedZone && isValidTimeZone(storedZone) ? storedZone : null;

    return {
      id: user.id,
      email: user.email,
      displayName,
      profileImageUrl,
      isActive: user.isActive,
      timeZone,
      roles,
      permissions,
      signInMethods,
      password: {
        set: !!status,
        changedAt: status?.passwordChangedAt ?? null,
        mustChange: status?.mustChange ?? false,
      },
      activeSessions,
      // Ignored while password sign-in is effectively off (#477).
      passwordChangeRequired:
        (options.passwordChangeRequired === true || status?.mustChange === true) &&
        (this.passwordSignIn ? await this.passwordSignIn.isEnabled() : true),
      // The first administrator (#477): may switch email and password sign-in.
      isSuperAdmin: isSuperAdmin(
        { email: user.email, isActive: user.isActive, roles: roles.map((r) => r.name) },
        this.configService,
      ),
    };
  }

  /**
   * Check if email matches the initial admin email
   */
  private isInitialAdminEmail(email: string): boolean {
    const initialAdminEmail = this.configService.get<string>('INITIAL_ADMIN_EMAIL');
    return initialAdminEmail ? email === initialAdminEmail.toLowerCase() : false;
  }
}
