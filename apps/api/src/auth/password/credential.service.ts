import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PasswordHasher } from './password-hasher';
import { LockSettings, LockState, isLocked, countFailure } from './lockout';

/** The provider name of a password identity in `user_identities`. */
export const LOCAL_PROVIDER = 'local';

/** What other code may know about a credential: never the hash. */
export interface CredentialStatus {
  set: boolean;
  mustChange: boolean;
  passwordChangedAt: Date | null;
  lockedUntil: Date | null;
  locked: boolean;
}

/** Credential counts across all users (never a row). */
export interface CredentialCountSummary {
  withPassword: number;
  locked: number;
  mustChange: number;
  /** Users with a password and no single sign-on identity (#477). */
  passwordOnly: number;
}

/**
 * Internal record used by the sign-in in this folder only. It carries the
 * encoded hash, so it never leaves `auth/password/`.
 */
export interface CredentialForVerification extends LockState {
  userId: string;
  passwordHash: string;
  mustChange: boolean;
}

type Tx = Prisma.TransactionClient | PrismaService;

/** Time to wait for a connection, and for the transaction that counts a failed sign-in. */
const FAILURE_TRANSACTION = { maxWait: 5_000, timeout: 5_000 };

/**
 * The only reader and writer of `user_credentials` (epic #381 section 3.4;
 * `apps/api/test/architecture/password-credentials.spec.ts`). It hashes
 * through PasswordHasher, never returns a hash outside this folder, and never
 * logs a password or a hash. Callers check the password policy first.
 */
@Injectable()
export class CredentialService {
  private readonly logger = new Logger(CredentialService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly hasher: PasswordHasher,
  ) {}

  /** Status without the hash; null when the user has no password. */
  async getStatus(userId: string, now: Date = new Date()): Promise<CredentialStatus | null> {
    const row = await this.prisma.userCredential.findUnique({
      where: { userId },
      select: { mustChange: true, passwordChangedAt: true, lockedUntil: true },
    });
    if (!row) return null;
    return {
      set: true,
      mustChange: row.mustChange,
      passwordChangedAt: row.passwordChangedAt,
      lockedUntil: row.lockedUntil,
      locked: isLocked(row, now),
    };
  }

  /**
   * Statuses of many users in one query (the users list), keyed by user id.
   * Users without a password are absent from the map. Never the hash.
   */
  async getStatuses(userIds: string[], now: Date = new Date()): Promise<Map<string, CredentialStatus>> {
    const result = new Map<string, CredentialStatus>();
    if (userIds.length === 0) return result;
    const rows =
      (await this.prisma.userCredential.findMany({
        where: { userId: { in: userIds } },
        select: { userId: true, mustChange: true, passwordChangedAt: true, lockedUntil: true },
      })) ?? [];
    for (const row of rows) {
      result.set(row.userId, {
        set: true,
        mustChange: row.mustChange,
        passwordChangedAt: row.passwordChangedAt,
        lockedUntil: row.lockedUntil,
        locked: isLocked(row, now),
      });
    }
    return result;
  }

  /** True when the user has a password. */
  async exists(userId: string, tx: Tx = this.prisma): Promise<boolean> {
    const row = await tx.userCredential.findUnique({ where: { userId }, select: { userId: true } });
    return !!row;
  }

  /** Sign-in only: the record with the hash and the lock state. */
  async getForVerification(userId: string): Promise<CredentialForVerification | null> {
    const row = await this.prisma.userCredential.findUnique({
      where: { userId },
      select: {
        userId: true,
        passwordHash: true,
        mustChange: true,
        failedAttempts: true,
        lockedUntil: true,
        lastFailedAt: true,
      },
    });
    return row ?? null;
  }

  /**
   * Sets (or replaces) a user's password: hashes it, stores who set it and
   * whether it must be changed, clears the lock, and makes sure the `local`
   * identity exists.
   */
  async setPassword(
    user: { id: string; email: string },
    password: string,
    options: { mustChange: boolean; setById: string | null },
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const passwordHash = await this.hasher.hash(password);
    const now = new Date();
    const write = async (client: Tx) => {
      await client.userCredential.upsert({
        where: { userId: user.id },
        create: {
          userId: user.id,
          passwordHash,
          passwordChangedAt: now,
          mustChange: options.mustChange,
          setById: options.setById,
        },
        update: {
          passwordHash,
          passwordChangedAt: now,
          mustChange: options.mustChange,
          setById: options.setById,
          failedAttempts: 0,
          lockedUntil: null,
          lastFailedAt: null,
        },
      });
      await this.ensureLocalIdentity(user, client);
    };
    if (tx) await write(tx);
    else await this.prisma.$transaction(async (t) => write(t));
    this.logger.log(`Password set for user ${user.id} (mustChange=${options.mustChange})`);
  }

  /**
   * Creates a credential only when none exists (first-administrator
   * bootstrap): it never overwrites. Returns false when one was there.
   */
  async createIfAbsent(
    user: { id: string; email: string },
    password: string,
    options: { mustChange: boolean; setById: string | null },
    tx?: Prisma.TransactionClient,
  ): Promise<boolean> {
    const client: Tx = tx ?? this.prisma;
    if (await this.exists(user.id, client)) return false;
    const passwordHash = await this.hasher.hash(password);
    await client.userCredential.create({
      data: {
        userId: user.id,
        passwordHash,
        passwordChangedAt: new Date(),
        mustChange: options.mustChange,
        setById: options.setById,
      },
    });
    await this.ensureLocalIdentity(user, client);
    return true;
  }

  /**
   * Counts a failed sign-in; locks at the threshold. The row is locked from the
   * read of the count to its write, so failures that arrive together on any
   * API process are all counted, as those of an unknown email are.
   */
  async recordFailure(
    credential: { userId: string },
    settings: LockSettings,
    now: Date = new Date(),
  ): Promise<{ lockedNow: boolean; lockedUntil: Date | null; failedAttempts: number }> {
    const where = { userId: credential.userId };
    const next = await this.prisma.$transaction(async (tx) => {
      // An update that changes nothing: it locks the row and reads what is stored.
      const row = await tx.userCredential.update({
        where,
        data: { failedAttempts: { increment: 0 } },
        select: { failedAttempts: true, lockedUntil: true, lastFailedAt: true },
      });
      const counted = countFailure(row, settings, now);
      await tx.userCredential.update({ where, data: counted.state });
      return counted;
    }, FAILURE_TRANSACTION);
    return {
      lockedNow: next.lockedNow,
      lockedUntil: next.state.lockedUntil,
      failedAttempts: next.state.failedAttempts,
    };
  }

  /**
   * A successful sign-in: clears the failure count and, when the stored hash
   * was made with older parameters, replaces it with a new hash of the same
   * password (`needsRehash`).
   */
  async recordSuccess(credential: CredentialForVerification, password: string): Promise<{ rehashed: boolean }> {
    const rehash = this.hasher.needsRehash(credential.passwordHash);
    const data: Prisma.UserCredentialUpdateInput = {
      failedAttempts: 0,
      lockedUntil: null,
      lastFailedAt: null,
    };
    if (rehash) data.passwordHash = await this.hasher.hash(password);
    const needsWrite = rehash || credential.failedAttempts !== 0 || !!credential.lockedUntil || !!credential.lastFailedAt;
    if (needsWrite) {
      await this.prisma.userCredential.update({ where: { userId: credential.userId }, data });
    }
    if (rehash) this.logger.log(`Password hash upgraded for user ${credential.userId}`);
    return { rehashed: rehash };
  }

  /** Clears a lock and the failure count. False when there is no password. */
  async unlock(userId: string): Promise<boolean> {
    const result = await this.prisma.userCredential.updateMany({
      where: { userId },
      data: { failedAttempts: 0, lockedUntil: null, lastFailedAt: null },
    });
    return result.count > 0;
  }

  /** Marks the password "must change at next sign-in". False when none. */
  async requireChange(userId: string): Promise<boolean> {
    const result = await this.prisma.userCredential.updateMany({
      where: { userId },
      data: { mustChange: true },
    });
    return result.count > 0;
  }

  /** True while the user must choose a new password. */
  async mustChange(userId: string): Promise<boolean> {
    const row = await this.prisma.userCredential.findUnique({
      where: { userId },
      select: { mustChange: true },
    });
    return row?.mustChange === true;
  }

  /**
   * Counts for the administrator's Authentication page (AUTH.10): users with
   * a password, locked now (`locked_until` in the future) and required to
   * choose a new one. Counts only; no row leaves this service.
   */
  async countSummary(now: Date = new Date()): Promise<CredentialCountSummary> {
    const [withPassword, locked, mustChange, passwordOnly] = await Promise.all([
      this.prisma.userCredential.count(),
      this.prisma.userCredential.count({ where: { lockedUntil: { gt: now } } }),
      this.prisma.userCredential.count({ where: { mustChange: true } }),
      // No identity other than `local`: they sign in only with the password.
      this.prisma.userCredential.count({
        where: { user: { identities: { none: { provider: { not: LOCAL_PROVIDER } } } } },
      }),
    ]);
    return { withPassword, locked, mustChange, passwordOnly };
  }

  /** The `local` identity (provider subject = the user id), created once. */
  private async ensureLocalIdentity(user: { id: string; email: string }, client: Tx): Promise<void> {
    await client.userIdentity.upsert({
      where: { provider_providerSubject: { provider: LOCAL_PROVIDER, providerSubject: user.id } },
      create: {
        userId: user.id,
        provider: LOCAL_PROVIDER,
        providerSubject: user.id,
        providerEmail: user.email,
      },
      update: {},
    });
  }
}
