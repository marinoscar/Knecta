import { Injectable, Optional } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { JobRunner } from '../common/jobs/job-runner';
import {
  ago,
  ANSWER_HEARTBEAT_INTERVAL_MS,
  ANSWER_STALE_MS,
  ANSWER_SWEEP_INTERVAL_MS,
  NO_HEARTBEAT_STALE_MS,
  NOT_STARTED_STALE_MS,
} from '../common/jobs/job-timing';
import { heartbeatStopped, LEFT_BEHIND_MESSAGE, LiveRows, type LeftBehindCode } from '../common/jobs/live-rows';
import { errorKind } from '../common/utils/error-kind';
import { PrismaService } from '../prisma/prisma.service';
import { auditAnswerCompleted } from './answer-completed-audit';
import { AnswerUsageRecorder } from './usage/answer-usage.recorder';

type Where = Prisma.DataChatMessageWhereInput;

/** What "Answer now" did (#1422). */
export type AnswerNowOutcome = 'stopping' | 'already_stopping' | 'not_running';

/** What the owner can ask of an answer this process writes. */
interface AnswerControls {
  /** Ends the answer (#817). */
  stop: AbortController;
  /** Ends the investigation of a Deep research answer: its report is written from what it found (#1422). */
  answerNow: AbortController;
}

/** How often the process that writes an answer looks whether its owner asked, at another API process, to stop it (#817) or for its report now (#1422). */
export const STOP_CHECK_INTERVAL_MS = 2_000;
/** How long the difference between this process's clock and the database's is kept. */
const CLOCK_KEPT_MS = 30_000;

/** The answer while it is being written. Nobody can claim one twice, so its status alone says that its worker still has it. */
export const liveAnswer = (id: string) => ({ id, status: 'generating' });

/** The metadata of a pending answer that no stream request has claimed: `createMessagePair` writes one of these. */
const UNCLAIMED: Where[] = [{ metadata: { equals: {} } }, { metadata: { equals: { mode: 'deep_research' } } }];

/**
 * The answers of the Data Agent (#819): the web chat, the MCP `ask_question`
 * tool and benchmark trials, the schema-only control arm included. All of them
 * run inside `whileAnswering`.
 */
@Injectable()
export class LiveAnswersService extends LiveRows<Where> {
  protected readonly noun = 'Data Agent answers';
  /** The answers this process writes, by message id. */
  private readonly controls = new Map<string, AnswerControls>();
  private clock = { offsetMs: 0, readAt: -Infinity };

  constructor(
    prisma: PrismaService,
    @Optional() host?: HttpAdapterHost,
    @Optional() jobs?: JobRunner,
    @Optional() private readonly usageRecorder?: AnswerUsageRecorder,
  ) {
    super(prisma, host, jobs);
  }

  /**
   * Runs the work on an answer with signs of life. `signal` aborts when its
   * owner stops it, `answerNow` when the owner asks for the report now.
   */
  async whileAnswering<T>(messageId: string, work: (signal: AbortSignal, answerNow: AbortSignal) => Promise<T>): Promise<T> {
    this.hold(messageId);
    const controls: AnswerControls = { stop: new AbortController(), answerNow: new AbortController() };
    this.controls.set(messageId, controls);
    const requestCheck = setInterval(() => void this.checkRequests(messageId, controls), STOP_CHECK_INTERVAL_MS);
    requestCheck.unref();
    try {
      // MCP and the web claimed it a moment ago; a benchmark trial claims nothing, so this is its first one
      const heartbeat = this.renew(messageId).catch(() => undefined);
      // A request stored between the claim and here: the work then begins with an aborted signal
      await Promise.all([heartbeat, this.checkRequests(messageId, controls)]);
      return await work(controls.stop.signal, controls.answerNow.signal);
    } finally {
      clearInterval(requestCheck);
      this.controls.delete(messageId);
      this.release(messageId);
    }
  }

  /**
   * Asks to stop an answer (#817). The request is stored, because another API
   * process may write the answer; the one that does ends it with what was
   * written. An answer that no process started on ends here. False when the
   * answer is not running; benchmark trials cannot be stopped this way.
   */
  async requestStop(messageId: string, chatId: string): Promise<boolean> {
    const { count } = await this.prisma.dataChatMessage.updateMany({
      where: { ...liveAnswer(messageId), chatId, role: 'assistant', chat: { benchmarkId: null } },
      data: { stopRequestedAt: new Date() },
    });
    if (count === 0) return false;
    const notStarted = await this.prisma.dataChatMessage.updateMany({
      where: { ...liveAnswer(messageId), OR: UNCLAIMED },
      data: { status: 'cancelled' },
    });
    if (notStarted.count > 0) await this.notStarted(messageId);
    this.controls.get(messageId)?.stop.abort();
    return true;
  }

  /**
   * "Answer now" (#1422): asks a running Deep research answer to stop
   * investigating and write its report. Stored like a stop, because another API
   * process may write the answer. `not_running` for anything else: a Standard
   * answer, one that no process started on or that has ended, a benchmark
   * trial, or an ontology without a semantic model, which runs no research.
   */
  async requestAnswerNow(messageId: string, chatId: string): Promise<AnswerNowOutcome> {
    const running: Where = {
      ...liveAnswer(messageId),
      chatId,
      role: 'assistant',
      // Both keys stay while it runs (`claimMessage`, `storeActivity`)
      AND: [{ metadata: { path: ['claimed'], equals: true } }, { metadata: { path: ['mode'], equals: 'deep_research' } }],
      chat: { benchmarkId: null, ontology: { semanticModelId: { not: null } } },
    };
    const { count } = await this.prisma.dataChatMessage.updateMany({
      where: { ...running, answerNowRequestedAt: null },
      data: { answerNowRequestedAt: new Date() },
    });
    if (count > 0) {
      this.controls.get(messageId)?.answerNow.abort();
      this.logger.log(`answer_now messageId=${messageId} chatId=${chatId}`);
      return 'stopping';
    }
    const asked = await this.prisma.dataChatMessage.findFirst({ where: running, select: { id: true } });
    return asked ? 'already_stopping' : 'not_running';
  }

  /** The audit event and the usage record of an answer that was stopped before any process started on it. Never throws: the answer has ended. */
  private async notStarted(messageId: string): Promise<void> {
    try {
      const message = await this.prisma.dataChatMessage.findUnique({
        where: { id: messageId },
        select: { chatId: true, metadata: true, createdAt: true, chat: { select: { ownerId: true, ontologyId: true, benchmarkId: true } } },
      });
      if (!message) return;
      const { mode } = (message.metadata ?? {}) as { mode?: string };
      await auditAnswerCompleted(this.prisma, {
        messageId,
        status: 'cancelled',
        metadata: { mode, llmCallCount: 0 },
        chatId: message.chatId,
        chat: message.chat,
      });
      void this.usageRecorder?.record({
        messageId,
        chatId: message.chatId,
        ...message.chat,
        status: 'cancelled',
        metadata: message.metadata,
        answeredAt: message.createdAt,
      });
    } catch (error) {
      this.logger.warn(`Could not audit the end of answer ${messageId} (${errorKind(error)})`);
    }
  }

  /** Reads what the owner asked for, at any API process. A stop wins, and can still come after "Answer now". */
  private async checkRequests(messageId: string, { stop, answerNow }: AnswerControls): Promise<void> {
    if (stop.signal.aborted) return;
    try {
      const asked = await this.prisma.dataChatMessage.findFirst({
        where: { ...liveAnswer(messageId), OR: [{ stopRequestedAt: { not: null } }, { answerNowRequestedAt: { not: null } }] },
        select: { stopRequestedAt: true, answerNowRequestedAt: true },
      });
      if (asked?.stopRequestedAt) stop.abort();
      else if (asked?.answerNowRequestedAt && !answerNow.signal.aborted) answerNow.abort();
    } catch (error) {
      this.logger.warn(`Could not look for a request to stop or finish answer ${messageId} (${errorKind(error)})`);
    }
  }

  /** The answers this process writes now, benchmark trials left out: those a drain waits for (#1405). */
  async countBeingWritten(): Promise<number> {
    const ids = [...this.jobs.held(this.type).keys()];
    if (ids.length === 0) return 0;
    try {
      return await this.prisma.dataChatMessage.count({ where: { id: { in: ids }, chat: { benchmarkId: null } } });
    } catch (error) {
      this.logger.warn(`Could not count the answers being written (${errorKind(error)})`);
      return ids.length;
    }
  }

  protected override get heartbeatMs(): number {
    return ANSWER_HEARTBEAT_INTERVAL_MS;
  }

  protected override get sweepEveryMs(): number {
    return ANSWER_SWEEP_INTERVAL_MS;
  }

  protected override get drains(): boolean {
    return true;
  }

  /**
   * The database's time. Signs of life and their limit are both measured by it,
   * so the clocks of two servers cannot make a living answer look dead. When it
   * cannot be read, the last difference known stands.
   */
  private async now(): Promise<Date> {
    const before = Date.now();
    if (before - this.clock.readAt >= CLOCK_KEPT_MS) {
      try {
        const [row] = await this.prisma.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
        this.clock = { offsetMs: row.now.getTime() - (before + Date.now()) / 2, readAt: Date.now() };
      } catch (error) {
        this.logger.warn(`Could not read the database clock (${errorKind(error)})`);
      }
    }
    return new Date(Date.now() + this.clock.offsetMs);
  }

  protected async leftBehind(code: LeftBehindCode): Promise<Where> {
    if (code === 'abandoned') {
      return {
        status: 'generating',
        heartbeatAt: null,
        createdAt: { lt: ago(NOT_STARTED_STALE_MS) },
        OR: UNCLAIMED,
        // A trial waits for no stream request
        chat: { benchmarkId: null },
      };
    }
    const silentSince = new Date((await this.now()).getTime() - ANSWER_STALE_MS);
    return {
      status: 'generating',
      OR: [
        { heartbeatFast: true, heartbeatAt: { lt: silentSince } },
        // Claimed, or written by a version that gives a sign of life less often (#819)
        { heartbeatFast: null, ...heartbeatStopped() },
        { heartbeatAt: null, createdAt: { lt: ago(NO_HEARTBEAT_STALE_MS) } },
      ],
    };
  }

  protected heldBy(): Where {
    return { status: 'generating' };
  }

  protected find(where: Where, take: number) {
    return this.prisma.dataChatMessage.findMany({ where, select: { id: true }, take });
  }

  protected async renew(id: string) {
    const heartbeatAt = await this.now();
    return this.prisma.dataChatMessage.updateMany({ where: liveAnswer(id), data: { heartbeatAt, heartbeatFast: true } });
  }

  /** Benchmark trials are ended, not audited, as with `data_agent.answer_completed`. */
  protected async end(id: string, code: LeftBehindCode, where: Where) {
    const message = await this.prisma.dataChatMessage.findUnique({
      where: { id },
      select: { chatId: true, metadata: true, createdAt: true, chat: { select: { ownerId: true, ontologyId: true, benchmarkId: true } } },
    });
    if (!message) return null;
    const { mode } = (message.metadata ?? {}) as { mode?: string };
    const metadata = { ...(mode ? { mode } : {}), error: code };
    const { count } = await this.prisma.dataChatMessage.updateMany({
      where: { AND: [{ id }, where] },
      data: { status: 'failed', content: LEFT_BEHIND_MESSAGE[code], metadata },
    });
    if (count === 0) return null;
    if (message.chat.benchmarkId) return { audit: null };
    void this.usageRecorder?.record({ messageId: id, chatId: message.chatId, ...message.chat, status: 'failed', metadata, answeredAt: message.createdAt });
    return {
      audit: {
        action: 'data_agent.answer_interrupted',
        targetType: 'data_chat_message',
        meta: { messageId: id, chatId: message.chatId, ontologyId: message.chat.ontologyId },
      },
    };
  }
}
