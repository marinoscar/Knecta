import { Injectable, Optional } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { JobRunner } from '../common/jobs/job-runner';
import { ago, NO_HEARTBEAT_STALE_MS, NOT_STARTED_STALE_MS } from '../common/jobs/job-timing';
import { heartbeatStopped, LEFT_BEHIND_MESSAGE, LiveRows, type LeftBehindCode } from '../common/jobs/live-rows';
import { PrismaService } from '../prisma/prisma.service';

type Where = Prisma.DataChatMessageWhereInput;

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

  constructor(prisma: PrismaService, @Optional() host?: HttpAdapterHost, @Optional() jobs?: JobRunner) {
    super(prisma, host, jobs);
  }

  /** Runs the work on an answer with signs of life. */
  async whileAnswering<T>(messageId: string, work: () => Promise<T>): Promise<T> {
    this.hold(messageId);
    try {
      // MCP and the web claimed it a moment ago; a benchmark trial claims nothing, so this is its first one
      await this.renew(messageId).catch(() => undefined);
      return await work();
    } finally {
      this.release(messageId);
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
      select: { chatId: true, metadata: true, chat: { select: { ontologyId: true, benchmarkId: true } } },
    });
    if (!message) return null;
    const { mode } = (message.metadata ?? {}) as { mode?: string };
    const { count } = await this.prisma.dataChatMessage.updateMany({
      where: { AND: [{ id }, where] },
      data: { status: 'failed', content: LEFT_BEHIND_MESSAGE[code], metadata: { ...(mode ? { mode } : {}), error: code } },
    });
    if (count === 0) return null;
    if (message.chat.benchmarkId) return { audit: null };
    return {
      audit: {
        action: 'data_agent.answer_interrupted',
        targetType: 'data_chat_message',
        meta: { messageId: id, chatId: message.chatId, ontologyId: message.chat.ontologyId },
      },
    };
  }
}
