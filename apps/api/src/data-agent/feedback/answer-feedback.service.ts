import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { itemNotFound } from '../../access/access-items';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AnswerFeedbackQueueItem,
  AnswerFeedbackReviewStatus,
  AnswerFeedbackView,
  MessageAnswerFeedback,
  answerOutcome,
  evidenceSummary,
  finalSql,
} from './answer-feedback.types';
import { PutAnswerFeedbackDto } from './answer-feedback.dto';
import { AnswerReviewService } from './answer-review.service';
import { isClarificationReply, questionsOfAnswers } from '../answer-question';
import { canSaveVerified } from '../answers/answers.types';
import { VerifiedQueryAnswersService } from '../../ontologies/verified-queries/verified-query-answers.service';
import { readTracesPurged } from '../diagnostics/types';
import { errorKind } from '../../common/utils/error-kind';
import { totalPagesOf } from '../../common/utils/paging';
import { resolveDataAgentSettings } from '../../common/schemas/settings.schema';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';

/** 409 code: benchmark trial chats take no feedback. */
export const BENCHMARK_CHAT_NO_FEEDBACK = 'BENCHMARK_CHAT_NO_FEEDBACK';
/** 403 code: `dataAgent.feedback.enabled` is off (ANS.4, #975). */
export const FEEDBACK_DISABLED = 'FEEDBACK_DISABLED';
/** 409 code: the answer is still being written. */
export const MESSAGE_NOT_FINISHED = 'MESSAGE_NOT_FINISHED';

const QUEUE_INCLUDE = {
  message: { select: { id: true, status: true, metadata: true, createdAt: true } },
  user: { select: { id: true, displayName: true } },
  resolvedBy: { select: { id: true, displayName: true } },
} satisfies Prisma.DataAgentAnswerFeedbackInclude;

type QueueRow = Prisma.DataAgentAnswerFeedbackGetPayload<{ include: typeof QUEUE_INCLUDE }>;

/**
 * Answer feedback (DA4.18, #351).
 *
 * - The chat owner (`data_agent:write`) records or removes their own rating
 *   of an assistant message. Benchmark trial chats take none. While
 *   `dataAgent.feedback.enabled` is off (ANS.4, #975) none is recorded; what
 *   is stored stays, is still shown, and its owner can still remove it.
 * - A user with `ontologies:write` reads the ontology's review queue (the
 *   question, the final SQL, an evidence summary, the rating, reason and
 *   comment) and sets the review status.
 *
 * Feedback never creates or changes a verified query: "Save as verified
 * query" in the web app calls the verified-query endpoint as the signed-in
 * reviewer. No MCP tool reaches this service.
 *
 * Audit meta holds ids, the rating and the review status only. The comment,
 * the question, the SQL and values are never logged or audited.
 */
@Injectable()
export class AnswerFeedbackService {
  private readonly logger = new Logger(AnswerFeedbackService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly answerReviews: AnswerReviewService,
    private readonly systemSettings: SystemSettingsService,
    private readonly verifiedQueries: VerifiedQueryAnswersService,
  ) {}

  // ─── Chat owner ───

  /** Create or replace the user's feedback on one assistant message of their own chat. */
  async upsert(chatId: string, messageId: string, userId: string, dto: PutAnswerFeedbackDto): Promise<AnswerFeedbackView> {
    await this.assertEnabled();
    const { chat } = await this.ownMessage(chatId, messageId, userId);

    const existing = await this.prisma.dataAgentAnswerFeedback.findUnique({
      where: { messageId_userId: { messageId, userId } },
      select: { reviewStatus: true },
    });
    const reviewRequested = dto.reviewRequested === true;
    const reviewStatus = nextReviewStatus(existing?.reviewStatus ?? null, reviewRequested);
    const reopened = reviewStatus === 'open' || reviewStatus === 'none';
    const fields = {
      rating: dto.rating,
      reason: dto.rating === 'down' ? (dto.reason ?? null) : null,
      comment: dto.rating === 'down' && dto.comment ? dto.comment : null,
      reviewRequested,
      reviewStatus,
      ...(reopened ? { resolvedById: null, resolvedAt: null } : {}),
    };

    const row = await this.prisma.dataAgentAnswerFeedback.upsert({
      where: { messageId_userId: { messageId, userId } },
      create: { messageId, chatId, ontologyId: chat.ontologyId, userId, ...fields },
      update: fields,
    });

    await this.audit(userId, 'data_agent.feedback_recorded', row.id, {
      feedbackId: row.id,
      chatId,
      messageId,
      ontologyId: chat.ontologyId,
      rating: row.rating,
      reviewRequested: row.reviewRequested,
    });
    this.logger.log(`Feedback ${row.id} (${row.rating}) recorded on message ${messageId}`);
    return toView(row);
  }

  /** Remove the user's feedback on a message. 404 when there is none. */
  async remove(chatId: string, messageId: string, userId: string): Promise<void> {
    const { chat } = await this.ownMessage(chatId, messageId, userId);
    const existing = await this.prisma.dataAgentAnswerFeedback.findUnique({
      where: { messageId_userId: { messageId, userId } },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Feedback not found');
    await this.prisma.dataAgentAnswerFeedback.delete({ where: { id: existing.id } });
    await this.audit(userId, 'data_agent.feedback_removed', existing.id, {
      feedbackId: existing.id,
      chatId,
      messageId,
      ontologyId: chat.ontologyId,
    });
  }

  /**
   * The user's own feedback per message id, for GET /api/data-agent/chats/:id.
   * Messages without feedback are absent from the map.
   */
  async forMessages(userId: string, messageIds: string[]): Promise<Map<string, MessageAnswerFeedback>> {
    const out = new Map<string, MessageAnswerFeedback>();
    if (messageIds.length === 0) return out;
    const rows = await this.prisma.dataAgentAnswerFeedback.findMany({
      where: { userId, messageId: { in: messageIds } },
      select: {
        messageId: true,
        rating: true,
        reason: true,
        comment: true,
        reviewRequested: true,
        reviewStatus: true,
        updatedAt: true,
      },
    });
    for (const r of rows ?? []) {
      const { messageId, ...rest } = r;
      out.set(messageId, rest);
    }
    return out;
  }

  // ─── Reviewer (ontologies:write) ───

  /** The ontology's review queue, newest first. Benchmark trial chats are excluded. */
  async listQueue(
    ontologyId: string,
    query: { page: number; pageSize: number; reviewStatus?: AnswerFeedbackReviewStatus; rating?: 'up' | 'down' },
  ) {
    await this.assertOntology(ontologyId);
    const where: Prisma.DataAgentAnswerFeedbackWhereInput = {
      ontologyId,
      chat: { benchmarkId: null },
      ...(query.reviewStatus ? { reviewStatus: query.reviewStatus } : {}),
      ...(query.rating ? { rating: query.rating } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.dataAgentAnswerFeedback.findMany({
        where,
        include: QUEUE_INCLUDE,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.dataAgentAnswerFeedback.count({ where }),
    ]);
    const items = await this.toQueueItems(rows ?? []);
    return {
      items,
      total,
      page: query.page,
      pageSize: query.pageSize,
      totalPages: totalPagesOf(total, query.pageSize),
    };
  }

  /** Set the review status of one feedback item. `resolved` and `dismissed` record who and when. */
  async updateReview(
    ontologyId: string,
    feedbackId: string,
    reviewStatus: AnswerFeedbackReviewStatus,
    userId: string,
  ): Promise<AnswerFeedbackQueueItem> {
    const existing = await this.prisma.dataAgentAnswerFeedback.findFirst({
      where: { id: feedbackId, ontologyId, chat: { benchmarkId: null } },
      select: { id: true, chatId: true, messageId: true, reviewStatus: true },
    });
    if (!existing) throw new NotFoundException('Feedback not found');

    const closed = reviewStatus === 'resolved' || reviewStatus === 'dismissed';
    const row = await this.prisma.dataAgentAnswerFeedback.update({
      where: { id: feedbackId },
      data: {
        reviewStatus,
        resolvedById: closed ? userId : null,
        resolvedAt: closed ? new Date() : null,
      },
      include: QUEUE_INCLUDE,
    });
    await this.audit(userId, 'data_agent.feedback_reviewed', feedbackId, {
      feedbackId,
      chatId: existing.chatId,
      messageId: existing.messageId,
      ontologyId,
      from: existing.reviewStatus,
      reviewStatus,
    });
    const [item] = await this.toQueueItems([row]);
    return item;
  }

  // ─── Helpers ───

  /** 403 while the switch is off. The default (on) when the settings cannot be read, as `getFeatures` reports it. */
  private async assertEnabled(): Promise<void> {
    let stored: unknown;
    try {
      stored = (await this.systemSettings.getSettings())?.dataAgent;
    } catch (error) {
      this.logger.warn(`Could not read dataAgent.feedback.enabled, using the default (${errorKind(error)})`);
    }
    if (!resolveDataAgentSettings(stored).feedback.enabled) {
      throw new ForbiddenException({ code: FEEDBACK_DISABLED, message: 'Feedback on answers is switched off' });
    }
  }

  /** The chat (owned by the user, not a benchmark chat) and its finished assistant message, or 404/409/400. */
  private async ownMessage(chatId: string, messageId: string, userId: string) {
    const chat = await this.prisma.dataChat.findFirst({
      where: { id: chatId, ownerId: userId },
      select: { id: true, ontologyId: true, benchmarkId: true },
    });
    if (!chat) throw new NotFoundException('Chat not found');
    if (chat.benchmarkId) {
      throw new ConflictException({
        code: BENCHMARK_CHAT_NO_FEEDBACK,
        message: 'Benchmark trial chats take no feedback',
      });
    }
    const message = await this.prisma.dataChatMessage.findFirst({
      where: { id: messageId, chatId },
      select: { id: true, role: true, status: true },
    });
    if (!message) throw new NotFoundException('Message not found');
    if (message.role !== 'assistant') throw new BadRequestException('Only an answer can be rated');
    if (message.status === 'generating') {
      throw new ConflictException({ code: MESSAGE_NOT_FINISHED, message: 'The answer is still being written' });
    }
    return { chat, message };
  }

  private async assertOntology(ontologyId: string): Promise<void> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { id: true } });
    if (!ontology) throw itemNotFound('ontology', ontologyId);
  }

  /**
   * Adds the question each answer replied to (`questionsOfAnswers`) and the
   * answer's review.
   */
  private async toQueueItems(rows: QueueRow[]): Promise<AnswerFeedbackQueueItem[]> {
    if (rows.length === 0) return [];
    const questions = await questionsOfAnswers(
      this.prisma,
      rows.map((r) => ({ messageId: r.messageId, chatId: r.chatId, createdAt: r.message.createdAt, isReply: isClarificationReply(r.message.metadata) })),
    );
    const messageIds = [...new Set(rows.map((r) => r.messageId))];
    const reviews = await this.answerReviews.forMessages(messageIds);
    // Read only: which answers have an active verified query saved from them
    const verified = await this.verifiedQueries.verifiedAmong(messageIds);
    return rows.map((r) => {
      return {
        id: r.id,
        chatId: r.chatId,
        messageId: r.messageId,
        ontologyId: r.ontologyId,
        rating: r.rating,
        reason: r.reason,
        comment: r.comment,
        reviewRequested: r.reviewRequested,
        reviewStatus: r.reviewStatus,
        question: questions.get(r.messageId)?.question ?? null,
        sql: finalSql(r.message.metadata),
        canSaveVerified: canSaveVerified(r.message, verified.has(r.messageId)),
        evidenceSummary: evidenceSummary(r.message.metadata),
        outcome: answerOutcome(r.message.status, r.message.metadata),
        user: r.user ? { id: r.user.id, displayName: r.user.displayName ?? null } : null,
        resolvedBy: r.resolvedBy ? { id: r.resolvedBy.id, displayName: r.resolvedBy.displayName ?? null } : null,
        resolvedAt: r.resolvedAt,
        review: reviews.get(r.messageId) ?? null,
        tracesPurged: readTracesPurged(r.message.metadata) !== null,
        messageCreatedAt: r.message.createdAt,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    });
  }

  /** Audit with ids, the rating and statuses only. A failed write is logged and never fails the request. */
  private async audit(actorUserId: string, action: string, targetId: string, meta: Record<string, unknown>): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: {
          actorUserId,
          action,
          targetType: 'answer_feedback',
          targetId,
          meta: meta as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      this.logger.warn(`Audit ${action} for ${targetId} not written: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/**
 * The review status after the owner saves feedback: asking for a review opens
 * (or reopens) it; not asking clears an open request but keeps a reviewer's
 * `resolved` or `dismissed`.
 */
export function nextReviewStatus(
  current: AnswerFeedbackReviewStatus | null,
  reviewRequested: boolean,
): AnswerFeedbackReviewStatus {
  if (current === 'resolved' || current === 'dismissed') {
    return reviewRequested ? 'open' : current;
  }
  return reviewRequested ? 'open' : 'none';
}

function toView(row: {
  id: string;
  messageId: string;
  chatId: string;
  ontologyId: string;
  rating: AnswerFeedbackView['rating'];
  reason: AnswerFeedbackView['reason'];
  comment: string | null;
  reviewRequested: boolean;
  reviewStatus: AnswerFeedbackReviewStatus;
  createdAt: Date;
  updatedAt: Date;
}): AnswerFeedbackView {
  return {
    id: row.id,
    messageId: row.messageId,
    chatId: row.chatId,
    ontologyId: row.ontologyId,
    rating: row.rating,
    reason: row.reason,
    comment: row.comment,
    reviewRequested: row.reviewRequested,
    reviewStatus: row.reviewStatus,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
