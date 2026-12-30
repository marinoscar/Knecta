import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, hkdfSync } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { FAILURE_STREAK_RESET_MS, type LockState } from '../../auth/password/lockout';
import { MAX_TRACKED_EMAILS, SharedLimitStore, type AttemptResult, type WindowHit } from './shared-limit-store';

/** The purpose of the key derived from the server secret. */
const KEY_PURPOSE = 'knecta:shared-limits:v1';

/** Time to wait for a connection, and for the transaction of one failed sign-in. */
const ATTEMPT_TRANSACTION = { maxWait: 5_000, timeout: 5_000 };

/**
 * The answer when the store cannot be reached. It says nothing about the cause:
 * a database message could hold a key.
 */
export function limitsUnavailable(): HttpException {
  return new HttpException(
    { code: 'LIMITS_UNAVAILABLE', message: 'The request could not be checked. Try again later.' },
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}

/**
 * The shared limits in PostgreSQL (#1406). Times are the database's, so that
 * servers with different clocks count one window. Every key, email and proof is
 * stored as an HMAC under a key derived from the server secret (JWT_SECRET,
 * which every server shares): a row holds no email, address or token, and an
 * email cannot be found by guessing without the secret. Changing the secret
 * starts every count again.
 */
@Injectable()
export class PostgresSharedLimitStore extends SharedLimitStore {
  private readonly logger = new Logger(PostgresSharedLimitStore.name);
  private key: Buffer | null = null;
  private trimming: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {
    super();
  }

  /** What is stored in place of `value`. `scope` keeps the three uses apart. */
  keyedHash(scope: 'window' | 'email' | 'proof', value: string): string {
    if (!this.key) {
      const secret = this.config.get<string>('jwt.secret');
      if (!secret) throw new Error('The shared limits need the server secret');
      this.key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), KEY_PURPOSE, 32));
    }
    return createHmac('sha256', this.key).update(`${scope}\u0000${value}`).digest('hex');
  }

  async hit(limiter: string, key: string, windowMs: number): Promise<WindowHit> {
    return this.reach(async () => {
      const hash = this.keyedHash('window', key);
      const seconds = windowMs / 1000;
      // One statement: the row is locked from the read of `hits` to its write.
      const [row] = await this.prisma.$queryRaw<Array<{ hits: number; seconds_left: number }>>`
        INSERT INTO rate_limit_windows AS w (limiter, key_hash, hits, expires_at)
        VALUES (${limiter}, ${hash}, 1, statement_timestamp() + make_interval(secs => ${seconds}::float8))
        ON CONFLICT (limiter, key_hash) DO UPDATE SET
          hits = CASE WHEN w.expires_at <= statement_timestamp() THEN 1 ELSE LEAST(w.hits + 1, 1000000000) END,
          expires_at = CASE WHEN w.expires_at <= statement_timestamp() THEN EXCLUDED.expires_at ELSE w.expires_at END
        RETURNING w.hits, EXTRACT(EPOCH FROM (w.expires_at - statement_timestamp()))::float8 AS seconds_left
      `;
      return { hits: row.hits, msLeft: row.seconds_left * 1000 };
    });
  }

  async resetLimiter(limiter: string): Promise<void> {
    await this.reach(() => this.prisma.rateLimitWindow.deleteMany({ where: { limiter } }));
  }

  async readAttempts(email: string): Promise<LockState | null> {
    return this.reach(() =>
      this.prisma.unknownLoginAttempt.findUnique({
        where: { emailHash: this.keyedHash('email', email) },
        select: { failedAttempts: true, lockedUntil: true, lastFailedAt: true },
      }),
    );
  }

  async recordAttempt(email: string, apply: (state: LockState) => AttemptResult): Promise<AttemptResult> {
    let inserted = false;
    const result = await this.reach(() => {
      const emailHash = this.keyedHash('email', email);
      return this.prisma.$transaction(async (tx) => {
        // Makes the row when there is none, and locks it either way, in one statement.
        const [row] = await tx.$queryRaw<
          Array<{ failed_attempts: number; locked_until: Date | null; last_failed_at: Date | null; inserted: boolean }>
        >`
          INSERT INTO unknown_login_attempts AS a (email_hash, failed_attempts)
          VALUES (${emailHash}, 0)
          ON CONFLICT (email_hash) DO UPDATE SET failed_attempts = a.failed_attempts
          RETURNING a.failed_attempts, a.locked_until, a.last_failed_at, (a.xmax = 0) AS inserted
        `;
        inserted = row.inserted;
        const next = apply({
          failedAttempts: row.failed_attempts,
          lockedUntil: row.locked_until,
          lastFailedAt: row.last_failed_at,
        });
        await tx.unknownLoginAttempt.update({ where: { emailHash }, data: next.state });
        return next;
      }, ATTEMPT_TRANSACTION);
    });
    // Not awaited: a known email does no such work, and the answer must not take longer for an unknown one.
    if (inserted) void this.trimAttempts();
    return result;
  }

  async clearAttempts(email?: string): Promise<void> {
    await this.reach(() =>
      this.prisma.unknownLoginAttempt.deleteMany({
        where: email === undefined ? {} : { emailHash: this.keyedHash('email', email) },
      }),
    );
  }

  async useProof(proof: string, expiresAt: Date): Promise<boolean> {
    return this.reach(async () => {
      const hash = this.keyedHash('proof', proof);
      const epochSeconds = expiresAt.getTime() / 1000;
      // A row whose time is over is taken again; a live one is left, and no row comes back.
      const rows = await this.prisma.$queryRaw<Array<{ proof_hash: string }>>`
        INSERT INTO client_assertion_proofs AS p (proof_hash, expires_at)
        VALUES (${hash}, to_timestamp(${epochSeconds}::float8))
        ON CONFLICT (proof_hash) DO UPDATE SET expires_at = EXCLUDED.expires_at
          WHERE p.expires_at <= statement_timestamp()
        RETURNING p.proof_hash
      `;
      return rows.length === 1;
    });
  }

  async cleanup(): Promise<void> {
    const staleSeconds = FAILURE_STREAK_RESET_MS / 1000;
    await this.prisma.$executeRaw`DELETE FROM rate_limit_windows WHERE expires_at <= statement_timestamp()`;
    await this.prisma.$executeRaw`DELETE FROM client_assertion_proofs WHERE expires_at <= statement_timestamp()`;
    await this.prisma.$executeRaw`
      DELETE FROM unknown_login_attempts
      WHERE (locked_until IS NULL OR locked_until <= statement_timestamp())
        AND (last_failed_at IS NULL OR last_failed_at < statement_timestamp() - make_interval(secs => ${staleSeconds}::float8))
    `;
    await this.trimAttempts();
  }

  /** Keeps the `MAX_TRACKED_EMAILS` that failed last. One at a time in a process; never throws. */
  trimAttempts(): Promise<void> {
    this.trimming ??= (async () => {
      try {
        await this.prisma.$executeRaw`
          DELETE FROM unknown_login_attempts WHERE email_hash IN (
            SELECT email_hash FROM unknown_login_attempts
            ORDER BY last_failed_at DESC NULLS FIRST
            OFFSET ${MAX_TRACKED_EMAILS}
          )
        `;
      } catch (error) {
        this.logger.warn(`Trimming unknown sign-in attempts failed (${codeOf(error)})`);
      } finally {
        this.trimming = null;
      }
    })();
    return this.trimming;
  }

  /** Runs one use of the store; any failure is the same 503, logged by its code only. */
  private async reach<T>(work: () => PromiseLike<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      this.logger.error(`The shared limit store failed (${codeOf(error)})`);
      throw limitsUnavailable();
    }
  }
}

/** A Prisma error code or the error's class: never its message. */
function codeOf(error: unknown): string {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
  return typeof code === 'string' ? code : typeof name === 'string' ? name : 'unknown';
}
