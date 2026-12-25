import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes, createHash } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import { DeviceCodeStatus, Prisma } from '@prisma/client';
import { RawBodyHttpException } from '../common/exceptions/raw-body-http.exception';
import { totalPagesOf } from '../common/utils/paging';

/**
 * Error of the device token route in the RFC 8628 section 3.5 form: the body
 * `{ error, error_description }` is sent unchanged with status 400.
 */
export function deviceTokenError(error: string, description: string): RawBodyHttpException {
  return new RawBodyHttpException({ error, error_description: description }, 400);
}

/**
 * Service for handling Device Authorization Flow (RFC 8628)
 */
@Injectable()
export class DeviceAuthService {
  private readonly logger = new Logger(DeviceAuthService.name);

  // Characters for user code generation (unambiguous)
  private readonly USER_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  // Tracking last poll times for rate limiting
  private readonly pollTimestamps = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Generate a new device code pair
   */
  async generateDeviceCode(clientInfo?: Record<string, any>) {
    const expiryMinutes = this.configService.get<number>(
      'deviceAuth.expiryMinutes',
      15,
    );
    const pollInterval = this.configService.get<number>(
      'deviceAuth.pollInterval',
      5,
    );
    const appUrl = this.configService.get<string>('appUrl');

    // Generate device code (secure random string)
    const deviceCode = randomBytes(32).toString('hex');
    const deviceCodeHash = this.hashToken(deviceCode);

    // Generate user code (human-readable)
    const userCode = this.generateUserCode();

    // Calculate expiration
    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + expiryMinutes);

    // Store in database
    await this.prisma.deviceCode.create({
      data: {
        deviceCode: deviceCodeHash,
        userCode,
        status: DeviceCodeStatus.pending,
        clientInfo: clientInfo || {},
        scopes: [], // Future extension for scoped permissions
        expiresAt,
      },
    });

    this.logger.log(`Generated device code with user code: ${userCode}`);

    // Build response
    const verificationUri = `${appUrl}/activate`;
    const verificationUriComplete = `${verificationUri}?code=${userCode}`;

    return {
      deviceCode,
      userCode,
      verificationUri,
      verificationUriComplete,
      expiresIn: expiryMinutes * 60, // Convert to seconds
      interval: pollInterval,
    };
  }

  /**
   * Poll for device authorization status
   */
  async pollForToken(deviceCode: string) {
    const deviceCodeHash = this.hashToken(deviceCode);
    const pollInterval = this.configService.get<number>(
      'deviceAuth.pollInterval',
      5,
    );

    // Check rate limiting
    const lastPoll = this.pollTimestamps.get(deviceCodeHash);
    const now = Date.now();

    if (lastPoll && now - lastPoll < pollInterval * 1000) {
      throw deviceTokenError(
        'slow_down',
        'Polling too frequently. Please slow down.',
      );
    }

    // Update last poll timestamp
    this.pollTimestamps.set(deviceCodeHash, now);

    // Find device code
    const record = await this.prisma.deviceCode.findUnique({
      where: { deviceCode: deviceCodeHash },
      include: {
        user: {
          include: {
            userRoles: {
              include: {
                role: true,
              },
            },
          },
        },
      },
    });

    if (!record) {
      throw deviceTokenError(
        'invalid_grant',
        'Invalid device code',
      );
    }

    // `denied` is terminal: a refused or revoked code stays denied whatever its
    // expiry, and nothing writes another status over it. `refreshAccessToken`
    // tells a revoked device's refresh from token reuse by this status (#783).
    if (record.status === DeviceCodeStatus.denied) {
      throw deviceTokenError(
        'access_denied',
        'User denied the authorization request',
      );
    }

    // Check if expired
    if (record.expiresAt < new Date()) {
      await this.prisma.deviceCode.update({
        where: { id: record.id },
        data: { status: DeviceCodeStatus.expired },
      });

      throw deviceTokenError(
        'expired_token',
        'The device code has expired',
      );
    }

    // Check status
    switch (record.status) {
      case DeviceCodeStatus.pending:
        throw deviceTokenError(
          'authorization_pending',
          'User has not yet authorized this device',
        );

      case DeviceCodeStatus.expired:
        throw deviceTokenError(
          'expired_token',
          'The device code has expired',
        );

      case DeviceCodeStatus.approved:
        if (!record.user) {
          throw deviceTokenError(
            'invalid_grant',
            'User information not found',
          );
        }

        // Generate tokens
        // The refresh token is linked to this device code, so that revoking
        // the device session revokes it (and every token rotated from it).
        const tokens = await this.authService.generateFullTokens(
          record.user,
          {},
          record.id,
        );

        // Mark as used (update status to expired to prevent reuse)
        await this.prisma.deviceCode.update({
          where: { id: record.id },
          data: { status: DeviceCodeStatus.expired },
        });

        // Clean up poll timestamp
        this.pollTimestamps.delete(deviceCodeHash);

        this.logger.log(
          `Device authorized successfully for user: ${record.user.id}`,
        );

        return {
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken!,
          tokenType: 'Bearer',
          expiresIn: tokens.expiresIn,
        };

      default:
        throw deviceTokenError(
          'invalid_request',
          'Unknown device code status',
        );
    }
  }

  /**
   * Get activation info for the frontend
   */
  async getActivationInfo(userCode?: string) {
    const appUrl = this.configService.get<string>('appUrl');
    const verificationUri = `${appUrl}/activate`;

    if (!userCode) {
      return { verificationUri };
    }

    // Normalize user code
    const normalizedCode = userCode.toUpperCase().replace(/\s/g, '');

    // Find device code by user code
    const record = await this.prisma.deviceCode.findUnique({
      where: { userCode: normalizedCode },
    });

    if (!record) {
      throw new NotFoundException('Invalid user code');
    }

    // Check if expired
    if (record.expiresAt < new Date()) {
      throw new BadRequestException('This code has expired');
    }

    // Check if already processed
    if (
      record.status === DeviceCodeStatus.approved ||
      record.status === DeviceCodeStatus.denied
    ) {
      throw new BadRequestException('This code has already been processed');
    }

    return {
      verificationUri,
      userCode: record.userCode,
      clientInfo: record.clientInfo as Record<string, any> | undefined,
      expiresAt: record.expiresAt.toISOString(),
    };
  }

  /**
   * Authorize or deny a device
   */
  async authorizeDevice(userId: string, userCode: string, approve: boolean) {
    // Normalize user code
    const normalizedCode = userCode.toUpperCase().replace(/\s/g, '');

    // Find device code
    const record = await this.prisma.deviceCode.findUnique({
      where: { userCode: normalizedCode },
    });

    if (!record) {
      throw new NotFoundException('Invalid user code');
    }

    // Check if expired
    if (record.expiresAt < new Date()) {
      throw new BadRequestException('This code has expired');
    }

    // Check if already processed
    if (
      record.status === DeviceCodeStatus.approved ||
      record.status === DeviceCodeStatus.denied
    ) {
      throw new BadRequestException('This code has already been processed');
    }

    // Update status
    const newStatus = approve
      ? DeviceCodeStatus.approved
      : DeviceCodeStatus.denied;

    await this.prisma.deviceCode.update({
      where: { id: record.id },
      data: {
        status: newStatus,
        userId: approve ? userId : null,
      },
    });

    const action = approve ? 'approved' : 'denied';
    this.logger.log(
      `Device ${action} by user ${userId} with code: ${normalizedCode}`,
    );

    return {
      success: true,
      message: approve
        ? 'Device authorized successfully'
        : 'Device authorization denied',
    };
  }

  /**
   * The user's device sessions: codes approved and not yet exchanged for
   * tokens, and codes whose device still holds a live refresh token (a code
   * is `expired` once exchanged, so status alone does not show those).
   */
  async getUserDeviceSessions(
    userId: string,
    page: number = 1,
    pageSize: number = 10,
  ) {
    const skip = (page - 1) * pageSize;
    const now = new Date();
    const liveToken: Prisma.RefreshTokenWhereInput = {
      userId,
      revokedAt: null,
      expiresAt: { gt: now },
    };
    const where: Prisma.DeviceCodeWhereInput = {
      userId,
      OR: [
        { status: DeviceCodeStatus.approved },
        {
          status: { not: DeviceCodeStatus.denied },
          refreshTokens: { some: liveToken },
        },
      ],
    };

    const [rows, total] = await Promise.all([
      this.prisma.deviceCode.findMany({
        where,
        include: {
          refreshTokens: {
            where: liveToken,
            select: { expiresAt: true },
            orderBy: { expiresAt: 'desc' },
            take: 1,
          },
        },
        orderBy: {
          createdAt: 'desc',
        },
        skip,
        take: pageSize,
      }),
      this.prisma.deviceCode.count({ where }),
    ]);

    const items = rows.map((session) => {
      // A signed-in device: reported as `approved`, expiring when its
      // refresh token does (the code's own 15-minute expiry is long past).
      const live = session.refreshTokens?.[0];
      return {
        id: session.id,
        userCode: session.userCode,
        status: live ? DeviceCodeStatus.approved : session.status,
        clientInfo: session.clientInfo as Record<string, any> | undefined,
        createdAt: session.createdAt.toISOString(),
        expiresAt: (live?.expiresAt ?? session.expiresAt).toISOString(),
      };
    });
    return {
      items,
      total,
      page,
      pageSize,
      totalPages: totalPagesOf(total, pageSize),
      // The older names, deprecated
      sessions: items,
      limit: pageSize,
    };
  }

  /**
   * Revoke a device session: the code becomes `denied` and every live refresh
   * token issued for it is revoked in the same transaction, so the device
   * cannot refresh again. An access token it already holds lives until it
   * expires.
   */
  async revokeDeviceSession(userId: string, sessionId: string) {
    const session = await this.prisma.deviceCode.findUnique({
      where: { id: sessionId },
    });

    if (!session) {
      throw new NotFoundException('Session not found');
    }

    // Verify ownership
    if (session.userId !== userId) {
      throw new NotFoundException('Session not found');
    }

    const [, revoked] = await this.prisma.$transaction([
      this.prisma.deviceCode.update({
        where: { id: sessionId },
        data: { status: DeviceCodeStatus.denied },
      }),
      this.prisma.refreshToken.updateMany({
        where: { deviceCodeId: sessionId, userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
    const revokedTokens = revoked?.count ?? 0;

    this.logger.log(
      `Device session revoked: ${sessionId} by user: ${userId} (${revokedTokens} refresh tokens)`,
    );
    // Ids and a count only.
    await this.authService.recordAudit('auth.device_session_revoked', userId, {
      deviceCodeId: sessionId,
      revokedTokens,
    });

    return {
      success: true,
      message: 'Device session revoked successfully',
    };
  }

  /**
   * Clean up expired device codes (scheduled task). A code is kept while a
   * refresh token row that has not expired still points at it: a live one
   * makes the session listable and revocable, and a revoked one of a `denied`
   * code is how a refresh by the cut-off device is told from token reuse
   * (deleting the code would null the link). The token cleanup removes
   * revoked rows, after which the code goes too.
   */
  async cleanupExpiredCodes(): Promise<number> {
    const now = new Date();
    const result = await this.prisma.deviceCode.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: now } },
          {
            status: DeviceCodeStatus.expired,
            updatedAt: {
              lt: new Date(Date.now() - 24 * 60 * 60 * 1000), // 1 day old
            },
          },
        ],
        refreshTokens: { none: { expiresAt: { gt: now } } },
      },
    });

    this.logger.log(`Cleaned up ${result.count} expired device codes`);
    return result.count;
  }

  /**
   * Generate a human-readable user code
   */
  private generateUserCode(): string {
    const chars = this.USER_CODE_CHARS;
    let code = '';

    // Generate 8 random characters
    for (let i = 0; i < 8; i++) {
      const randomIndex = randomBytes(1)[0] % chars.length;
      code += chars[randomIndex];
    }

    // Format as XXXX-XXXX
    return `${code.substring(0, 4)}-${code.substring(4, 8)}`;
  }

  /**
   * Hash token for storage
   */
  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
