import { Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { PrismaService } from '../../prisma/prisma.service';
import { errorKind } from '../utils/error-kind';
import { ABANDONED_CHECK_INTERVAL_MS, ago, CLAIM_STALE_MS, HEARTBEAT_INTERVAL_MS } from './job-timing';

/** Why a row was ended by someone other than its worker. `abandoned`: it never started. */
export type LeftBehindCode = 'interrupted' | 'abandoned';

/** What a person reads about such a row. */
export const LEFT_BEHIND_MESSAGE: Record<LeftBehindCode, string> = {
  interrupted: 'Knecta restarted while this was running. Nothing is lost; try again.',
  abandoned: 'This was asked for but never started. Nothing is lost; try again.',
};

/** The heartbeat of a claimed row stopped: no process is behind it. */
export const heartbeatStopped = () => ({ heartbeatAt: { lt: ago(CLAIM_STALE_MS) } });

/** The audit row of an ended row: ids and codes only. */
export interface LeftBehindAudit {
  action: string;
  targetType: string;
  meta: Prisma.InputJsonObject;
}

/** Most rows of one kind ended in one round; the next round takes the rest. */
export const SWEEP_BATCH = 100;

/**
 * The rows of one kind of long-running work that live only as long as an API
 * process works on them (#819): a sign of life while it does, the end of those
 * a stopped process left behind, and the end of its own when this one stops.
 *
 * Every write is conditional. `W` is the condition: a sweep repeats the one it
 * found the row by, so a row that gave a sign of life since is left alone. The
 * worker ends its row only while the row is still live, so it cannot overwrite
 * one that was ended for it. Logs hold ids and error classes only.
 */
export abstract class LiveRows<W> implements OnApplicationBootstrap, OnModuleDestroy {
  protected readonly logger = new Logger(this.constructor.name);
  /** The rows this process works on, by id. */
  private readonly held = new Map<string, { token: string; timer: NodeJS.Timeout }>();
  private sweepTimer?: NodeJS.Timeout;
  private sweeping = false;
  private closing = false;

  protected constructor(
    protected readonly prisma: PrismaService,
    private readonly host?: HttpAdapterHost,
  ) {}

  /** For log lines, in the plural: "semantic model runs". */
  protected abstract readonly noun: string;
  /** The live rows that nobody works on, for this reason. */
  protected abstract leftBehind(code: LeftBehindCode): W;
  /** The live row that this process holds by `token`. */
  protected abstract heldBy(token: string): W;
  protected abstract find(where: W, take: number): Promise<{ id: string }[] | undefined>;
  /** Writes the heartbeat, only while the row is live and held by `token`. */
  protected abstract renew(id: string, token: string): Promise<unknown>;
  /** Ends the row if it still meets `where`; null when it does not. `audit` null: ended, nothing to audit. */
  protected abstract end(id: string, code: LeftBehindCode, where: W): Promise<{ audit: LeftBehindAudit | null } | null>;

  // ─── The worker ───────────────────────────────────────────────────────────

  /** Gives signs of life for a row until `release`. The claim itself wrote the first one, with this token. */
  hold(id: string, token: string = randomUUID()): void {
    this.release(id);
    const beat = () =>
      void this.renew(id, token).catch((error) =>
        this.logger.warn(`Could not write the heartbeat of ${this.noun} row ${id} (${errorKind(error)})`),
      );
    const timer = setInterval(beat, HEARTBEAT_INTERVAL_MS);
    timer.unref();
    this.held.set(id, { token, timer });
  }

  /** The work on a row is over, whatever its outcome. */
  release(id: string): void {
    clearInterval(this.held.get(id)?.timer);
    this.held.delete(id);
  }

  // ─── The sweep ────────────────────────────────────────────────────────────

  /**
   * Now and every `ABANDONED_CHECK_INTERVAL_MS`: after a quick restart the last
   * heartbeat is still recent, and another API process can die while this one
   * runs. A maintenance command, which has no server, ends nothing.
   */
  onApplicationBootstrap(): void {
    if (this.host && !this.host.httpAdapter) return;
    void this.sweep();
    this.sweepTimer = setInterval(() => void this.sweep(), ABANDONED_CHECK_INTERVAL_MS);
    this.sweepTimer.unref();
  }

  /** Ends what nobody works on. What this process holds is left alone, also when its heartbeat is late. Never throws. */
  async sweep(): Promise<void> {
    if (this.sweeping || this.closing) return;
    this.sweeping = true;
    try {
      // `abandoned` first: a row that never started can be old enough for both
      for (const code of ['abandoned', 'interrupted'] as const) {
        const where = this.leftBehind(code);
        const rows = (await this.find(where, SWEEP_BATCH)) ?? [];
        const ended: string[] = [];
        for (const { id } of rows) {
          if (this.closing) return;
          if (!this.held.has(id) && (await this.endOne(id, code, where))) ended.push(id);
        }
        if (ended.length > 0) this.logger.warn(`Ended ${ended.length} ${this.noun} as ${code} (${ended.join(', ')})`);
      }
    } catch (error) {
      this.logger.error(`Could not look for interrupted ${this.noun} (${errorKind(error)})`);
    } finally {
      this.sweeping = false;
    }
  }

  /** Ends this process's own rows at once. A signal calls it too (`common/shutdown.ts`). */
  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    clearInterval(this.sweepTimer);
    const held = [...this.held];
    held.forEach(([id]) => this.release(id));
    await Promise.all(held.map(([id, { token }]) => this.endOne(id, 'interrupted', this.heldBy(token))));
  }

  private async endOne(id: string, code: LeftBehindCode, where: W): Promise<boolean> {
    let ended: { audit: LeftBehindAudit | null } | null;
    try {
      ended = await this.end(id, code, where);
    } catch (error) {
      this.logger.warn(`Could not end ${this.noun} row ${id} as ${code} (${errorKind(error)})`);
      return false;
    }
    if (ended?.audit) {
      const { action, targetType, meta } = ended.audit;
      // Nobody did it: no actor
      await this.prisma.auditEvent
        .create({ data: { actorUserId: null, action, targetType, targetId: id, meta: { ...meta, code } } })
        .catch((error) => this.logger.warn(`Audit ${action} for ${id} not written (${errorKind(error)})`));
    }
    return ended !== null;
  }
}
