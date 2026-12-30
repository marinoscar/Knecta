import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { UserListQueryDto } from './dto/user-list-query.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UpdateUserRolesDto } from './dto/update-user-roles.dto';
import { CreateUserDto, InviteUserDto, SetUserPasswordDto } from './dto/admin-users.dto';
import { ownedItemCounts } from '../access/owned-item-counts';
import { DEFAULT_ROLE, ROLES } from '../common/constants/roles.constants';
import { AuthService } from '../auth/auth.service';
import { AllowlistService } from '../allowlist/allowlist.service';
import {
  CredentialService,
  CredentialStatus,
  LOCAL_PROVIDER,
} from '../auth/password/credential.service';
import { PasswordPolicy } from '../auth/password/password-policy';
import { PasswordGenerator } from '../auth/password/password-generator';
import { totalPagesOf } from '../common/utils/paging';

/** Id prefix of a pending invitation in the users list. */
export const INVITATION_ID_PREFIX = 'invite:';

export type SignInMethod = 'google' | 'microsoft' | 'local';
export type PasswordStatus = 'none' | 'set' | 'must_change' | 'locked';
export type UserStatus = 'active' | 'disabled' | 'invited';

/** One row of GET /api/users (and the result of POST /api/users). */
export interface UserListItem {
  id: string;
  email: string;
  displayName: string | null;
  providerDisplayName: string | null;
  profileImageUrl: string | null;
  providerProfileImageUrl: string | null;
  isActive: boolean;
  /** Null: no cap of their own (#991), also for an invitation. */
  dailyTokenCap: number | null;
  roles: string[];
  createdAt: Date;
  updatedAt: Date;
  signInMethods: SignInMethod[];
  passwordStatus: PasswordStatus;
  status: UserStatus;
  lockedUntil: string | null;
  ownedItemCount: number;
}

const SIGN_IN_METHODS: readonly SignInMethod[] = ['google', 'microsoft', 'local'];

/** The sign-in methods of a user from its identities, in a fixed order. */
export function signInMethodsOf(identities: Array<{ provider: string }>): SignInMethod[] {
  const providers = new Set(identities.map((i) => i.provider));
  return SIGN_IN_METHODS.filter((m) => providers.has(m));
}

/** locked > must_change > set > none. */
export function passwordStatusOf(credential: CredentialStatus | null): PasswordStatus {
  if (!credential) return 'none';
  if (credential.locked) return 'locked';
  if (credential.mustChange) return 'must_change';
  return 'set';
}

function userExists() {
  return new ConflictException({
    code: 'USER_EXISTS',
    message: 'A user with this email already exists.',
  });
}

function noPassword() {
  return new ConflictException({
    code: 'NO_PASSWORD',
    message: 'This user has no password.',
  });
}

function invalidRole(name: string) {
  return new BadRequestException({
    code: 'INVALID_ROLE',
    message: `Unknown role: ${name}`,
  });
}

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly authService: AuthService,
    private readonly allowlist: AllowlistService,
    private readonly credentials: CredentialService,
    private readonly passwordPolicy: PasswordPolicy,
    private readonly passwordGenerator: PasswordGenerator,
  ) {}

  /**
   * List users with pagination and filtering.
   *
   * Pending invitations (allowlist entries not claimed yet, AUTH.5) are
   * rows too, with `status: 'invited'` and `id: 'invite:<allowlistId>'`.
   * The list is the users (sorted as asked) followed by the invitations
   * (sorted the same way, `createdAt` = when the entry was added); `total`
   * counts both, so pages run through users first, then invitations.
   * `search` and `role` filter invitations too (an entry without an invited
   * role counts as the default role); `isActive` or `status=active|disabled`
   * leaves them out, `status=invited` lists only them.
   */
  async listUsers(query: UserListQueryDto) {
    const { page, pageSize, search, role, isActive, sortBy, sortOrder, status } = query;
    const skip = (page - 1) * pageSize;

    // Build where clause
    const where: any = {};

    if (search) {
      where.OR = [
        { email: { contains: search, mode: 'insensitive' } },
        { displayName: { contains: search, mode: 'insensitive' } },
        { providerDisplayName: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (role) {
      where.userRoles = {
        some: {
          role: { name: role },
        },
      };
    }

    if (isActive !== undefined) {
      where.isActive = isActive;
    }
    if (status === 'active') where.isActive = true;
    if (status === 'disabled') where.isActive = false;

    const includeUsers = status !== 'invited';
    const includeInvitations =
      status === 'invited' || (status === undefined && isActive === undefined);
    const inviteWhere = this.invitationWhere(search, role);

    const [usersTotal, invitationsTotal] = await Promise.all([
      includeUsers ? this.prisma.user.count({ where }) : Promise.resolve(0),
      includeInvitations
        ? this.prisma.allowedEmail.count({ where: inviteWhere })
        : Promise.resolve(0),
    ]);
    const usersCount = usersTotal ?? 0;
    const invitationsCount = invitationsTotal ?? 0;

    const users =
      includeUsers && skip < usersCount
        ? ((await this.prisma.user.findMany({
            where,
            skip,
            take: pageSize,
            orderBy: { [sortBy]: sortOrder },
            include: {
              userRoles: {
                include: { role: true },
              },
              identities: { select: { provider: true } },
            },
          })) ?? [])
        : [];

    const remaining = pageSize - users.length;
    const invitations =
      includeInvitations && remaining > 0 && invitationsCount > 0
        ? ((await this.prisma.allowedEmail.findMany({
            where: inviteWhere,
            skip: Math.max(0, skip - usersCount),
            take: remaining,
            orderBy: { [sortBy === 'email' ? 'email' : 'addedAt']: sortOrder },
          })) ?? [])
        : [];

    const userIds = users.map((u) => u.id);
    const [statuses, owned] = await Promise.all([this.credentials.getStatuses(userIds), ownedItemCounts(this.prisma, userIds)]);

    const items = [
      ...users.map((user) => this.toListItem(user, statuses.get(user.id) ?? null, owned.get(user.id))),
      ...invitations.map((entry) => this.invitationToListItem(entry)),
    ];
    const total = usersCount + invitationsCount;

    return {
      items,
      total,
      page,
      pageSize,
      totalPages: totalPagesOf(total, pageSize),
    };
  }

  /** Pending invitations matching the list filters. */
  private invitationWhere(search?: string, role?: string): Prisma.AllowedEmailWhereInput {
    const and: Prisma.AllowedEmailWhereInput[] = [{ claimedById: null }];
    if (search) and.push({ email: { contains: search, mode: 'insensitive' } });
    if (role) {
      and.push(
        role === DEFAULT_ROLE
          ? { OR: [{ invitedRole: role }, { invitedRole: null }] }
          : { invitedRole: role },
      );
    }
    return and.length === 1 ? and[0] : { AND: and };
  }

  /** One row of the users list: never a hash or a password. */
  private toListItem(
    user: {
      id: string;
      email: string;
      displayName: string | null;
      providerDisplayName: string | null;
      profileImageUrl: string | null;
      providerProfileImageUrl: string | null;
      isActive: boolean;
      dailyTokenCap: number | null;
      createdAt: Date;
      updatedAt: Date;
      userRoles: Array<{ role: { name: string } }>;
      identities?: Array<{ provider: string }>;
    },
    credential: CredentialStatus | null,
    ownedItemCount = 0,
  ): UserListItem {
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      providerDisplayName: user.providerDisplayName,
      profileImageUrl: user.profileImageUrl,
      providerProfileImageUrl: user.providerProfileImageUrl,
      isActive: user.isActive,
      dailyTokenCap: user.dailyTokenCap,
      roles: (user.userRoles ?? []).map((ur) => ur.role.name),
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      signInMethods: signInMethodsOf(user.identities ?? []),
      passwordStatus: passwordStatusOf(credential),
      status: user.isActive ? 'active' : 'disabled',
      lockedUntil: credential?.locked ? (credential.lockedUntil?.toISOString() ?? null) : null,
      ownedItemCount,
    };
  }

  /** A pending invitation as a row of the users list. */
  private invitationToListItem(entry: {
    id: string;
    email: string;
    invitedRole: string | null;
    addedAt: Date;
  }): UserListItem {
    return {
      id: `${INVITATION_ID_PREFIX}${entry.id}`,
      email: entry.email,
      displayName: null,
      providerDisplayName: null,
      profileImageUrl: null,
      providerProfileImageUrl: null,
      isActive: false,
      dailyTokenCap: null,
      roles: [entry.invitedRole ?? DEFAULT_ROLE],
      createdAt: entry.addedAt,
      updatedAt: entry.addedAt,
      signInMethods: [],
      passwordStatus: 'none',
      status: 'invited',
      lockedUntil: null,
      ownedItemCount: 0,
    };
  }

  // ===========================================================================
  // Administrator account and password actions (AUTH.5, epic #381)
  // ===========================================================================

  /**
   * Adds a user with a password: allowlist entry (added when missing, marked
   * claimed), the user through the same path as the first sign-in, the
   * `local` identity and the credential. 409 USER_EXISTS for an existing
   * email (case-insensitive).
   */
  async createUserWithPassword(dto: CreateUserDto, adminUserId: string): Promise<UserListItem> {
    const email = dto.email;
    await this.assertNoUser(email);
    await this.assertRoleExists(dto.role);
    await this.passwordPolicy.assert(dto.password, email);

    const created = await this.prisma.$transaction(async (tx) => {
      const user = await this.authService.createUserWithRole(tx, { email, roleName: dto.role });
      if (!user) throw invalidRole(dto.role);
      await this.credentials.setPassword(
        { id: user.id, email: user.email },
        dto.password,
        { mustChange: dto.mustChange, setById: adminUserId },
        tx,
      );
      await this.allowlist.claimForCreatedUser(email, user.id, adminUserId, tx);
      return user;
    });

    await this.createAuditEvent(adminUserId, 'user.created_by_admin', 'user', created.id, {
      role: dto.role,
      signInMethod: 'local',
      mustChange: dto.mustChange,
    });
    this.logger.log(`User ${created.id} created with a password by admin ${adminUserId}`);

    const user = await this.prisma.user.findUnique({
      where: { id: created.id },
      include: { userRoles: { include: { role: true } }, identities: { select: { provider: true } } },
    });
    const status = await this.credentials.getStatus(created.id);
    const row = (user ?? created) as any;
    return this.toListItem(
      { ...row, identities: row.identities ?? [{ provider: LOCAL_PROVIDER }] },
      status,
    );
  }

  /**
   * Invites a single sign-on account: the allowlist entry with the role it
   * gets at first sign-in. No user and no password. 409 USER_EXISTS when the
   * email already has a user.
   */
  async inviteUser(dto: InviteUserDto, adminUserId: string) {
    await this.assertNoUser(dto.email);
    await this.assertRoleExists(dto.role);
    const entry = await this.allowlist.invite(dto.email, dto.role, adminUserId);
    if (entry.claimed) throw userExists();

    await this.createAuditEvent(adminUserId, 'user.invited', 'allowed_email', entry.id, {
      role: dto.role,
    });
    this.logger.log(`Invitation ${entry.id} added by admin ${adminUserId}`);

    return {
      id: `${INVITATION_ID_PREFIX}${entry.id}`,
      email: entry.email,
      role: dto.role,
      status: 'invited' as const,
    };
  }

  /**
   * Sets or replaces a user's password (also for a single sign-on user
   * without one), clears the lock and the failure count, and signs the user
   * out everywhere (all refresh tokens revoked). Not for the administrator's
   * own account: 400 USE_CHANGE_PASSWORD.
   */
  async setPassword(
    userId: string,
    dto: SetUserPasswordDto,
    adminUserId: string,
  ): Promise<void> {
    if (userId === adminUserId) {
      throw new BadRequestException({
        code: 'USE_CHANGE_PASSWORD',
        message: 'Use "Change password" to change your own password.',
      });
    }
    const user = await this.findUserOr404(userId);
    await this.passwordPolicy.assert(dto.password, user.email);

    await this.credentials.setPassword(
      { id: user.id, email: user.email },
      dto.password,
      { mustChange: dto.mustChange, setById: adminUserId },
    );
    await this.authService.revokeAllUserTokens(user.id);

    await this.createAuditEvent(adminUserId, 'auth.password_set_by_admin', 'user', user.id, {
      mustChange: dto.mustChange,
      sessionsRevoked: true,
    });
    this.logger.log(`Password of user ${user.id} set by admin ${adminUserId}`);
  }

  /** A password that passes the policy. Nothing is stored or logged. */
  async generatePassword(): Promise<{ password: string }> {
    return { password: await this.passwordGenerator.generate() };
  }

  /** Clears a lock and the failure count. 409 NO_PASSWORD without one. */
  async unlock(userId: string, adminUserId: string): Promise<void> {
    const user = await this.findUserOr404(userId);
    if (!(await this.credentials.unlock(user.id))) throw noPassword();
    await this.createAuditEvent(adminUserId, 'auth.account_unlocked', 'user', user.id, {});
    this.logger.log(`User ${user.id} unlocked by admin ${adminUserId}`);
  }

  /**
   * Marks the password "must change at next sign-in" and signs the user out
   * everywhere. 409 NO_PASSWORD without one.
   */
  async requirePasswordChange(userId: string, adminUserId: string): Promise<void> {
    const user = await this.findUserOr404(userId);
    if (!(await this.credentials.requireChange(user.id))) throw noPassword();
    await this.authService.revokeAllUserTokens(user.id);
    await this.createAuditEvent(adminUserId, 'auth.password_change_required', 'user', user.id, {
      mustChange: true,
      sessionsRevoked: true,
    });
    this.logger.log(`Password change required for user ${user.id} by admin ${adminUserId}`);
  }

  /** Signs a user out of every device: all refresh tokens revoked. */
  async revokeSessions(userId: string, adminUserId: string): Promise<void> {
    const user = await this.findUserOr404(userId);
    await this.authService.revokeAllUserTokens(user.id);
    await this.createAuditEvent(adminUserId, 'auth.sessions_revoked', 'user', user.id, {
      scope: 'all',
      byAdmin: true,
    });
    this.logger.log(`Sessions of user ${user.id} revoked by admin ${adminUserId}`);
  }

  private async findUserOr404(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) {
      throw new NotFoundException(`User with ID ${id} not found`);
    }
    return user;
  }

  /** 409 USER_EXISTS when a user has this email (case-insensitive). */
  private async assertNoUser(email: string): Promise<void> {
    const existing = await this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true },
    });
    if (existing) throw userExists();
  }

  private async assertRoleExists(name: string): Promise<void> {
    const role = await this.prisma.role.findUnique({ where: { name } });
    if (!role) throw invalidRole(name);
  }

  /**
   * Get user by ID
   */
  async getUserById(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: {
        userRoles: {
          include: { role: true },
        },
        identities: {
          select: {
            provider: true,
            providerEmail: true,
            createdAt: true,
          },
        },
      },
    });

    if (!user) {
      throw new NotFoundException(`User with ID ${id} not found`);
    }

    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      providerDisplayName: user.providerDisplayName,
      profileImageUrl: user.profileImageUrl,
      providerProfileImageUrl: user.providerProfileImageUrl,
      isActive: user.isActive,
      dailyTokenCap: user.dailyTokenCap,
      roles: user.userRoles.map((ur) => ur.role.name),
      identities: user.identities,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }

  /**
   * Update user (admin actions)
   */
  async updateUser(
    id: string,
    dto: UpdateUserDto,
    adminUserId: string,
  ) {
    // Prevent admin from deactivating themselves
    if (dto.isActive === false && id === adminUserId) {
      throw new ForbiddenException('Cannot deactivate your own account');
    }

    const user = await this.prisma.user.findUnique({ where: { id } });

    if (!user) {
      throw new NotFoundException(`User with ID ${id} not found`);
    }

    const updated = await this.prisma.user.update({
      where: { id },
      data: {
        displayName: dto.displayName,
        isActive: dto.isActive,
        dailyTokenCap: dto.dailyTokenCap,
      },
      include: {
        userRoles: {
          include: { role: true },
        },
      },
    });

    // Log audit event
    await this.createAuditEvent(adminUserId, 'user:update', 'user', id, {
      changes: dto,
    });

    this.logger.log(`User ${id} updated by admin ${adminUserId}`);

    return {
      id: updated.id,
      email: updated.email,
      displayName: updated.displayName,
      providerDisplayName: updated.providerDisplayName,
      profileImageUrl: updated.profileImageUrl,
      providerProfileImageUrl: updated.providerProfileImageUrl,
      isActive: updated.isActive,
      dailyTokenCap: updated.dailyTokenCap,
      roles: updated.userRoles.map((ur) => ur.role.name),
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
    };
  }

  /**
   * Update user roles
   */
  async updateUserRoles(
    id: string,
    dto: UpdateUserRolesDto,
    adminUserId: string,
  ) {
    // Prevent admin from removing their own admin role
    if (id === adminUserId && !dto.roleNames.includes(ROLES.ADMIN)) {
      throw new ForbiddenException('Cannot remove admin role from yourself');
    }

    const user = await this.prisma.user.findUnique({ where: { id } });

    if (!user) {
      throw new NotFoundException(`User with ID ${id} not found`);
    }

    // Validate all roles exist
    const roles = await this.prisma.role.findMany({
      where: { name: { in: dto.roleNames } },
    });

    if (roles.length !== dto.roleNames.length) {
      const foundNames = roles.map((r) => r.name);
      const invalid = dto.roleNames.filter((n) => !foundNames.includes(n));
      throw new BadRequestException(`Invalid roles: ${invalid.join(', ')}`);
    }

    // Replace all roles in a transaction
    await this.prisma.$transaction(async (tx) => {
      // Remove existing roles
      await tx.userRole.deleteMany({ where: { userId: id } });

      // Add new roles
      await tx.userRole.createMany({
        data: roles.map((role) => ({
          userId: id,
          roleId: role.id,
        })),
      });
    });

    // Log audit event
    await this.createAuditEvent(adminUserId, 'user:roles_update', 'user', id, {
      newRoles: dto.roleNames,
    });

    this.logger.log(
      `User ${id} roles updated to [${dto.roleNames.join(', ')}] by admin ${adminUserId}`,
    );

    return this.getUserById(id);
  }

  /**
   * Create audit event
   */
  private async createAuditEvent(
    actorUserId: string,
    action: string,
    targetType: string,
    targetId: string,
    meta: Record<string, unknown>,
  ) {
    await this.prisma.auditEvent.create({
      data: {
        actorUserId,
        action,
        targetType,
        targetId,
        meta: meta as any,
      },
    });
  }
}
