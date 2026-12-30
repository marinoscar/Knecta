import { Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { PrismaService } from '../../prisma/prisma.service';
import { errorKind } from '../utils/error-kind';
import { JobClaim } from './job-claim';
import { JobRunner } from './job-runner';
import { ago, CLAIM_STALE_MS } from './job-timing';
import type { MyJobsReader } from './my-jobs';

/** Why a row was ended by someone other than its worker. `abandoned`: it never started. */
export type LeftBehindCode = 'interrupted' | 'abandoned';

/** `abandoned` first: a row that never started can be old enough for both. */
const LEFT_BEHIND_CODES = ['abandoned', 'interrupted'] as const;

interface Found<W> {
  id: string;
  code: LeftBehindCode;
  where: W;
}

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
 *
 * A job type of the `JobRunner`. Work that still runs inside a request calls
 * `hold`; a subclass that runs it in the background starts it with
 * `this.jobs.start(this.type, …)` and keeps the sweep.
 */
export abstract class LiveRows<W> implements OnApplicationBootstrap, OnModuleDestroy {
  protected readonly logger = new Logger(this.constructor.name);
  protected readonly jobs: JobRunner;
  /** The name of the job type. */
  protected readonly type = this.constructor.name;

  protected constructor(
    protected readonly prisma: PrismaService,
    host?: HttpAdapterHost,
    jobs?: JobRunner,
  ) {
    this.jobs = jobs ?? new JobRunner(host);
    const noun = () => this.noun;
    const mine = () => this.mine;
    const sweepEveryMs = () => this.sweepEveryMs;
    const drains = () => this.drains;
    this.jobs.register<Found<W>>({
      name: this.type,
      // A field of the subclass, set after this constructor
      get noun() {
        return noun();
      },
      get mine() {
        return mine();
      },
      get sweepEveryMs() {
        return sweepEveryMs();
      },
      get drains() {
        return drains();
      },
      findAbandoned: () => this.findLeftBehind(),
      onAbandoned: 'interrupt',
      recover: ({ id, code, where }) => this.endOne(id, code, where),
      // Nobody goes on with these: they end now, not when their heartbeat is old
      release: (claims) => Promise.all(claims.map(({ id, token }) => this.endOne(id, 'interrupted', this.heldBy(token)))),
      swept: (ended) => {
        for (const code of LEFT_BEHIND_CODES) {
          const ids = ended.filter((row) => row.code === code).map(({ id }) => id);
          if (ids.length > 0) this.logger.warn(`Ended ${ids.length} ${this.noun} as ${code} (${ids.join(', ')})`);
        }
      },
    });
  }

  /** For log lines, in the plural: "semantic model runs". */
  protected abstract readonly noun: string;
  /** For `GET /api/jobs/mine`; without it, these rows are not listed there. */
  protected get mine(): MyJobsReader | undefined {
    return undefined;
  }
  /** How often a sign of life is given; the shared interval without it. */
  protected get heartbeatMs(): number | undefined {
    return undefined;
  }
  /** A sweep of its own, more often than the shared one. */
  protected get sweepEveryMs(): number | undefined {
    return undefined;
  }
  /** Waited for, not given back, when the process drains before it stops (#1405). */
  protected get drains(): boolean {
    return false;
  }
  /** The live rows that nobody works on, for this reason. */
  protected abstract leftBehind(code: LeftBehindCode): W | Promise<W>;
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
      this.renew(id, token).catch((error) =>
        this.logger.warn(`Could not write the heartbeat of ${this.noun} row ${id} (${errorKind(error)})`),
      );
    // The row's own status tells its worker to stop, not this sign of life
    this.jobs.hold(this.type, new JobClaim({ id, token }, { hold: async () => (await beat(), true), everyMs: this.heartbeatMs }));
  }

  /** The work on a row is over, whatever its outcome. */
  release(id: string): void {
    this.jobs.held(this.type).get(id)?.claim.close();
  }

  // ─── The sweep ────────────────────────────────────────────────────────────

  /** The runner does this for every type of job; these three are for a service that stands alone. */
  onApplicationBootstrap(): void {
    this.jobs.onApplicationBootstrap();
  }

  /** Ends what nobody works on. What this process holds is left alone, also when its heartbeat is late. Never throws. */
  async sweep(): Promise<void> {
    await this.jobs.sweep(this.type);
  }

  /** Ends this process's own rows at once. */
  async onModuleDestroy(): Promise<void> {
    await this.jobs.close(this.type);
  }

  private async *findLeftBehind(): AsyncGenerator<Found<W>> {
    for (const code of LEFT_BEHIND_CODES) {
      const where = await this.leftBehind(code);
      for (const { id } of (await this.find(where, SWEEP_BATCH)) ?? []) yield { id, code, where };
    }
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
