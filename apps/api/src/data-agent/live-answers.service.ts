import { Injectable, Optional } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { JobRunner } from '../common/jobs/job-runner';
import { ago, NO_HEARTBEAT_STALE_MS, NOT_STARTED_STALE_MS } from '../common/jobs/job-timing';
import { heartbeatStopped, LEFT_BEHIND_MESSAGE, LiveRows, type LeftBehindCode } from '../common/jobs/live-rows';
import { errorKind } from '../common/utils/error-kind';
import { PrismaService } from '../prisma/prisma.service';
import { auditAnswerCompleted } from './answer-completed-audit';
import { AnswerUsageRecorder } from './usage/answer-usage.recorder';

type Where = Prisma.DataChatMessageWhereInput;

/** How often the process that writes an answer looks whether its owner asked, at another API process, to stop it (#817). */
export const STOP_CHECK_INTERVAL_MS = 2_000;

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
  /** Stops the answers this process writes, by message id. */
  private readonly stops = new Map<string, AbortController>();

  constructor(
    prisma: PrismaService,
    @Optional() host?: HttpAdapterHost,
    @Optional() jobs?: JobRunner,
    @Optional() private readonly usageRecorder?: AnswerUsageRecorder,
  ) {
    super(prisma, host, jobs);
  }

  /** Runs the work on an answer with signs of life. `signal` aborts when its owner stops it. */
  async whileAnswering<T>(messageId: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.hold(messageId);
    const stop = new AbortController();
    this.stops.set(messageId, stop);
    const stopCheck = setInterval(() => void this.checkStop(messageId, stop), STOP_CHECK_INTERVAL_MS);
    stopCheck.unref();
    try {
      // MCP and the web claimed it a moment ago; a benchmark trial claims nothing, so this is its first one
      const heartbeat = this.renew(messageId).catch(() => undefined);
      // A stop stored between the claim and here: the work then begins with an aborted signal
      await Promise.all([heartbeat, this.checkStop(messageId, stop)]);
      return await work(stop.signal);
    } finally {
      clearInterval(stopCheck);
      this.stops.delete(messageId);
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
    this.stops.get(messageId)?.abort();
    return true;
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

  private async checkStop(messageId: string, stop: AbortController): Promise<void> {
    if (stop.signal.aborted) return;
    try {
      const asked = await this.prisma.dataChatMessage.findFirst({
        where: { ...liveAnswer(messageId), stopRequestedAt: { not: null } },
        select: { id: true },
      });
      if (asked) stop.abort();
    } catch (error) {
      this.logger.warn(`Could not look for a stop request of answer ${messageId} (${errorKind(error)})`);
    }
  }

  protected leftBehind(code: LeftBehindCode): Where {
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
    return {
      status: 'generating',
      OR: [heartbeatStopped(), { heartbeatAt: null, createdAt: { lt: ago(NO_HEARTBEAT_STALE_MS) } }],
    };
  }

  protected heldBy(): Where {
    return { status: 'generating' };
  }

  protected find(where: Where, take: number) {
    return this.prisma.dataChatMessage.findMany({ where, select: { id: true }, take });
  }

  protected renew(id: string) {
    return this.prisma.dataChatMessage.updateMany({ where: liveAnswer(id), data: { heartbeatAt: new Date() } });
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
