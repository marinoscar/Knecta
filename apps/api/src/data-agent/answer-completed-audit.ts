import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { errorKind } from '../common/utils/error-kind';
import type { PrismaService } from '../prisma/prisma.service';
import { answerCompletedAuditMeta } from './feedback/answer-feedback.types';

const logger = new Logger('AnswerCompletedAudit');

/**
 * `data_agent.answer_completed`: ids, mode, outcome, tier, LLM calls and
 * duration only (never the question, the answer, SQL or a value). Benchmark
 * trial chats are not audited. A failed audit write never fails the answer.
 */
export async function auditAnswerCompleted(
  prisma: PrismaService,
  answer: {
    messageId: string;
    status: string;
    metadata: unknown;
    chatId: string | undefined;
    chat: { ownerId: string; ontologyId: string; benchmarkId: string | null } | null;
  },
): Promise<void> {
  const { messageId, status, metadata, chatId, chat } = answer;
  if (!chat || !chatId || chat.benchmarkId) return;
  try {
    await prisma.auditEvent.create({
      data: {
        actorUserId: chat.ownerId,
        action: 'data_agent.answer_completed',
        targetType: 'data_chat_message',
        targetId: messageId,
        meta: answerCompletedAuditMeta({
          chatId,
          messageId,
          ontologyId: chat.ontologyId,
          status,
          metadata,
        }) as unknown as Prisma.InputJsonValue,
      },
    });
  } catch (error) {
    logger.warn(`Audit data_agent.answer_completed for message ${messageId} not written (${errorKind(error)})`);
  }
}
