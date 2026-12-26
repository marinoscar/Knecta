import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { withoutJobColumns } from '../../common/jobs/job-columns';
import { resolveDataAgentSettings } from '../../common/schemas/settings.schema';
import { totalPagesOf } from '../../common/utils/paging';
import { VerifiedQueryAnswersService } from '../../ontologies/verified-queries/verified-query-answers.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { datasetsOf } from '../../semantic-models/suggestions/suggestion-input';
import { questionsOfAnswers } from '../answer-question';
import { auditFilters } from '../diagnostics/admin-diagnostics.service';
import { diagnosticsCountSql, diagnosticsIdsSql } from '../diagnostics/admin-diagnostics.sql';
import { DiagnosticsExportService } from '../diagnostics/diagnostics-export.service';
import { ratingScope, splitRatings } from '../diagnostics/rating-scope';
import { ANSWER_REVIEW_INCLUDE, toAnswerReviewView } from '../feedback/answer-review.types';
import {
  ANSWERS_EXPORT_CONTENT_TYPES,
  ANSWERS_EXPORT_MAX,
  ANSWERS_EXPORT_PAGE_SIZE,
  answersTable,
  writeAnswersFile,
  type AnswerExportRow,
} from './answers-export';
import {
  answersInsightsSql,
  answersListSql,
  answersScopeSql,
  answersSummarySql,
  type AnswerRow,
  type AnswersCountRow,
  type InsightsSqlRow,
} from './answers.sql';
import {
  canSaveVerified,
  personName,
  toAnswerSummary,
  withoutRunRecord,
  type AnswerDetail,
  type AnswersSummary,
  type AnswerSummary,
  type AnswerSummaryPage,
  type FeedbackFacts,
} from './answers.types';
import {
  INSIGHTS_DEFAULT_DAYS,
  type AnswersExportQuery,
  type AnswersFilters,
  type AnswersInsightsQuery,
  type AnswersListQuery,
  type AnswersSummaryQuery,
} from './dto/answers-query.dto';
import { ANSWER_OUTSIDE_HISTORY, clampPeriod, historyCutoff, type HistoryWindow } from './history-window';
import {
  buildInsights,
  countVerifiedQueriesByDataset,
  INSIGHTS_MAX_ANSWERS,
  type AnswerInsights,
  type InsightsRating,
} from './insights';

/** A spreadsheet of answers and the figures of its headers. */
export interface AnswersExport {
  /** The ontology id at most: never a name or a question. */
  filename: string;
  contentType: string;
  /** Answers in the file (at most `ANSWERS_EXPORT_MAX`). */
  count: number;
  /** Answers that match the filters. */
  total: number;
  truncated: boolean;
  body: Buffer;
}

/** The newest change first, so the first `down` is the newest one. */
const FEEDBACK_NEWEST_FIRST = [{ updatedAt: 'desc' }, { id: 'desc' }] satisfies Prisma.DataAgentAnswerFeedbackOrderByWithRelationInput[];

/** The period asked of Insights: `to` is now unless given, `from` 30 days before it. A `from` in the future gives an empty period. */
function insightsPeriod({ from, to }: AnswersInsightsQuery): { from: Date; to: Date } {
  const end = to ?? new Date(Math.max(Date.now(), from?.getTime() ?? 0));
  return { from: from ?? new Date(end.getTime() - INSIGHTS_DEFAULT_DAYS * 24 * 60 * 60 * 1000), to: end };
}

/**
 * Answers (ANS.2, #973; Insights: ANS.7, #978; docs/specs/ANSWERS.md): what people asked on an
 * ontology and how it was answered, for an administrator, and one answer
 * whole, also for a reviewer.
 *
 * The routes check `data_agent:diagnostics` for the list, the summary and
 * Insights; `getAnswer` decides for itself. Benchmark trial chats and answers still
 * being written are never listed, counted or returned, nor is an answer older
 * than the history window that no review keeps (`historyOf`; ANS.4, #975). It writes nothing but
 * its audit rows. Not reachable through MCP.
 *
 * Audit and logs hold ids, filters, codes and counts: never a question, a
 * comment, SQL, an answer or a value.
 */
@Injectable()
export class AnswersService {
  private readonly logger = new Logger(AnswersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly diagnosticsExport: DiagnosticsExportService,
    private readonly verifiedQueries: VerifiedQueryAnswersService,
    private readonly systemSettings: SystemSettingsService,
  ) {}

  async list(ontologyId: string, userId: string, query: AnswersListQuery): Promise<AnswerSummaryPage> {
    await this.assertOntology(ontologyId);
    const started = Date.now();
    const { page, pageSize, ...filters } = query;
    const history = await this.historyOf({ ontologyId, from: filters.from });
    const scope = await this.scopeOf(ontologyId, filters, history);
    const [items, counted] = await Promise.all([
      this.readPage(scope, pageSize, (page - 1) * pageSize),
      this.prisma.$queryRaw<Array<{ total: number }>>(diagnosticsCountSql(scope)),
    ]);
    const total = Number(counted?.[0]?.total ?? 0);
    await this.audit(userId, 'data_agent.answers_listed', 'ontology', ontologyId, {
      ontologyId,
      filters: auditedFilters(filters),
      page,
      pageSize,
      count: items.length,
      total,
    });
    this.logger.log(
      `Answers listed: ontology=${ontologyId} page=${page} pageSize=${pageSize} items=${items.length} total=${total} ms=${Date.now() - started}`,
    );
    return { items, total, page, pageSize, totalPages: totalPagesOf(total, pageSize), historyFrom: history?.from ?? null };
  }

  /** Counts of the answers of a period. Not audited. */
  async summary(ontologyId: string, query: AnswersSummaryQuery): Promise<AnswersSummary> {
    await this.assertOntology(ontologyId);
    const [history, feedback, verified] = await Promise.all([
      this.historyOf({ ontologyId, from: query.from }),
      this.prisma.dataAgentAnswerFeedback.findMany({
        where: { ontologyId },
        select: { messageId: true, rating: true, reviewStatus: true },
      }),
      this.verifiedQueries.verifiedMessageIds(ontologyId),
    ]);
    const openReview = [...new Set((feedback ?? []).filter((f) => f.reviewStatus === 'open').map((f) => f.messageId))];
    const [counts] = await this.prisma.$queryRaw<AnswersCountRow[]>(
      answersSummarySql(answersScopeSql({ ontologyId, history, filters: query }), { ...splitRatings(feedback ?? []), openReview, verified }),
    );
    const helpful = Number(counts?.helpful ?? 0);
    const notRight = Number(counts?.notRight ?? 0);
    return {
      answers: Number(counts?.answers ?? 0),
      rated: helpful + notRight,
      helpful,
      notRight,
      openReviews: Number(counts?.openReviews ?? 0),
      cannotAnswer: Number(counts?.cannotAnswer ?? 0),
      toVerify: Number(counts?.toVerify ?? 0),
    };
  }

  /**
   * The figures of the Insights tab for a period, by default the last 30
   * days. Counts and names of datasets, models and concepts only; not audited.
   *
   * `period.from` of the result is moved to the history cutoff. A kept answer
   * before it is counted in every figure when it is in the period asked for,
   * as in the summary.
   *
   * With `allTime` (#1027) the period starts at the oldest answer read, kept
   * ones included. The weeks are still those of the history: what is hidden
   * between a kept answer and the cutoff is not shown as zero.
   */
  async insights(ontologyId: string, query: AnswersInsightsQuery): Promise<AnswerInsights> {
    await this.assertOntology(ontologyId);
    const started = Date.now();
    const { from, to } = query.allTime ? { from: undefined, to: query.to ?? new Date() } : insightsPeriod(query);
    const history = await this.historyOf({ ontologyId, from });
    const [rows, ratings, activeQueries, datasets] = await Promise.all([
      // One more than the limit tells whether the period was cut
      this.prisma.$queryRaw<InsightsSqlRow[]>(
        answersInsightsSql(answersScopeSql({ ontologyId, history, filters: { from, to } }), INSIGHTS_MAX_ANSWERS + 1),
      ),
      this.ratingsOf(ontologyId),
      this.verifiedQueries.activeQueries(ontologyId),
      this.modelDatasets(ontologyId),
    ]);
    const saved = new Set(activeQueries.map((q) => q.sourceMessageId));
    const truncated = rows.length > INSIGHTS_MAX_ANSWERS;
    const answers = (truncated ? rows.slice(0, INSIGHTS_MAX_ANSWERS) : rows).map(({ messageId, usedVerifiedQuery, ...row }) => ({
      ...row,
      verified: usedVerifiedQuery || saved.has(messageId),
      ratings: ratings.get(messageId) ?? [],
    }));
    // Newest first: the last one is the oldest. Without answers the period is empty
    const asked = { from: from ?? answers.at(-1)?.createdAt ?? to, to };
    const insights = buildInsights(answers, {
      period: clampPeriod(asked, history),
      truncated,
      verifiedQueries: activeQueries.length,
      verifiedQueriesByDataset: datasets && countVerifiedQueriesByDataset(activeQueries, datasets),
    });
    this.logger.log(
      `Answers insights: ontology=${ontologyId} answers=${answers.length} truncated=${truncated} ms=${Date.now() - started}`,
    );
    return query.allTime ? { ...insights, period: { ...insights.period, from: asked.from.toISOString() } } : insights;
  }

  /**
   * One answer with its conversation.
   *
   * - `data_agent:diagnostics`, while Answers is on
   *   (`dataAgent.diagnostics.enabled`): any answer, the whole conversation.
   * - `ontologies:write`, whatever the switch says: an answer that has
   *   feedback or a review (the rule of the review queue), and of its
   *   conversation only such answers. The technical record of the run
   *   (`metadata.diagnostics`, `metadata.activity`) is left out, unless the
   *   chat is the caller's own (#1040).
   *
   * `fullAccess` says which of the two it was.
   *
   * For both, an answer older than the history window that no review keeps is
   * 404 `ANSWER_OUTSIDE_HISTORY`, and is left out of the conversation. It is
   * told only to a caller who may read the answer.
   */
  async getAnswer(ontologyId: string, messageId: string, user: RequestUser): Promise<AnswerDetail> {
    const holdsDiagnostics = user.permissions.includes(PERMISSIONS.DATA_AGENT_DIAGNOSTICS);
    const canReview = user.permissions.includes(PERMISSIONS.ONTOLOGIES_WRITE);
    if (!holdsDiagnostics && !canReview) throw this.forbidden();
    const asAdministrator = holdsDiagnostics && (await this.diagnosticsExport.isEnabled());
    // With the switch off the administrator's path does not exist
    if (!asAdministrator && !canReview) throw new NotFoundException('Not found');

    await this.assertOntology(ontologyId);
    const message = await this.prisma.dataChatMessage.findFirst({
      where: { id: messageId, role: 'assistant', status: { not: 'generating' }, chat: { ontologyId, benchmarkId: null } },
    });
    if (!message) throw new NotFoundException('Message not found');
    const { chatId } = message;

    const [feedback, reviewRow] = await Promise.all([
      this.prisma.dataAgentAnswerFeedback.findMany({
        where: { messageId },
        select: {
          userId: true,
          rating: true,
          reason: true,
          comment: true,
          reviewRequested: true,
          reviewStatus: true,
          createdAt: true,
          user: { select: { displayName: true, providerDisplayName: true } },
        },
        orderBy: FEEDBACK_NEWEST_FIRST,
      }),
      this.prisma.dataAgentAnswerReview.findUnique({ where: { messageId }, include: ANSWER_REVIEW_INCLUDE }),
    ]);
    if (!asAdministrator && feedback.length === 0 && !reviewRow) {
      throw holdsDiagnostics ? new NotFoundException('Not found') : this.forbidden();
    }
    const history = await this.historyOf({ ontologyId, chatId });
    if (history && message.createdAt < history.from && !history.keptMessageIds.includes(messageId)) {
      throw new NotFoundException({ code: ANSWER_OUTSIDE_HISTORY, message: 'This answer is older than the history that Answers shows' });
    }

    const answers = (await this.readPage(answersScopeSql({ ontologyId, history, chatId }))).reverse();
    const summary = answers.find((a) => a.messageId === messageId);
    if (!summary) throw new NotFoundException('Message not found');
    const reviewed = asAdministrator ? null : await this.reviewedMessageIds(chatId);
    const conversation = answers.filter((a) => !reviewed || a.rating !== null || reviewed.has(a.messageId));

    const saved = (await this.verifiedQueries.forMessages([messageId])).get(messageId) ?? null;
    const savedBy = saved?.createdByUserId ? await this.namesOf([saved.createdByUserId]) : null;

    await this.audit(user.id, 'data_agent.answer_viewed', 'data_chat_message', messageId, { ontologyId, chatId, messageId });
    const stored = withoutJobColumns(message);
    return {
      fullAccess: asAdministrator,
      summary,
      question: summary.question,
      message: asAdministrator || summary.userId === user.id ? stored : { ...stored, metadata: withoutRunRecord(stored.metadata) },
      feedback: feedback.map(({ user: author, ...f }) => ({ ...f, userName: personName(author) })),
      review: reviewRow ? toAnswerReviewView(reviewRow) : null,
      conversation: conversation.map((a) => ({
        messageId: a.messageId,
        question: a.question,
        outcome: a.outcome,
        rating: a.rating,
        current: a.messageId === messageId,
      })),
      verifiedQuery: saved && { ...saved, createdByUserName: savedBy?.get(saved.createdByUserId ?? '') ?? null },
      canSaveVerified: canSaveVerified(message, saved?.status === 'active'),
    };
  }

  /**
   * The newest matching answers as a spreadsheet, at most `ANSWERS_EXPORT_MAX`,
   * of one ontology or, with null, of every one that is not being deleted.
   *
   * The ids are selected once and the rows are read by id, so an answer that
   * arrives or is rated meanwhile neither repeats nor pushes out another. One
   * deleted meanwhile is left out, and `count` is what the file holds.
   */
  async export(ontologyId: string | null, userId: string, query: AnswersExportQuery): Promise<AnswersExport> {
    if (ontologyId !== null) await this.assertOntology(ontologyId);
    const started = Date.now();
    const { format, ...filters } = query;
    const history = await this.historyOf({ ontologyId, from: filters.from });
    const scope = await this.scopeOf(ontologyId, filters, history);
    const selected = await this.prisma.$queryRaw<Array<{ id: string }>>(diagnosticsIdsSql(scope, ANSWERS_EXPORT_MAX + 1));
    const messageIds = (selected ?? []).slice(0, ANSWERS_EXPORT_MAX).map((r) => r.id);
    const truncated = (selected ?? []).length > ANSWERS_EXPORT_MAX;

    const rows: AnswerExportRow[] = [];
    for (let i = 0; i < messageIds.length; i += ANSWERS_EXPORT_PAGE_SIZE) {
      const page = await this.readPage(
        answersScopeSql({ ontologyId, history, messageIds: messageIds.slice(i, i + ANSWERS_EXPORT_PAGE_SIZE) }),
      );
      const ontologies = ontologyId === null ? await this.ontologiesOf(page.map((a) => a.chatId)) : null;
      for (const answer of page) rows.push({ answer, ontology: ontologies?.get(answer.chatId) });
    }
    let total = rows.length;
    if (truncated) {
      const counted = await this.prisma.$queryRaw<Array<{ total: number }>>(diagnosticsCountSql(scope));
      total = Math.max(total, Number(counted?.[0]?.total ?? 0));
    }
    const body = writeAnswersFile(format, answersTable(rows, ontologyId === null));

    await this.audit(userId, 'data_agent.answers_exported', 'ontology', ontologyId ?? 'all', {
      scope: ontologyId === null ? 'all' : 'ontology',
      ontologyId,
      filters: auditedFilters(filters),
      format,
      count: rows.length,
      truncated,
    });
    this.logger.log(
      `Answers exported: ontology=${ontologyId ?? 'all'} format=${format} count=${rows.length} total=${total} truncated=${truncated} ms=${Date.now() - started}`,
    );
    return {
      filename: `answers-${ontologyId === null ? 'all' : `ontology-${ontologyId}`}.${format}`,
      contentType: ANSWERS_EXPORT_CONTENT_TYPES[format],
      count: rows.length,
      total,
      truncated,
      body,
    };
  }

  // ─── Shared by the list, one answer and the downloads ───

  /**
   * The history window (ANS.4, #975) of one ontology or, with null, of every
   * one. Null when it leaves nothing out: everything is kept
   * (`dataAgent.diagnostics.retentionDays` 0), or the period starts inside it.
   * `chatId` limits the kept answers that are read to one chat.
   */
  private async historyOf({ ontologyId, from, chatId }: { ontologyId: string | null; from?: Date; chatId?: string }): Promise<HistoryWindow | null> {
    const { dataAgent } = await this.systemSettings.getSettings();
    const cutoff = historyCutoff(new Date(), resolveDataAgentSettings(dataAgent).diagnostics.retentionDays);
    if (!cutoff || (from && from >= cutoff)) return null;
    const kept = await this.prisma.dataAgentAnswerReview.findMany({
      where: {
        ...(ontologyId === null ? {} : { ontologyId }),
        ...(chatId ? { chatId } : {}),
        keepTraces: true,
        message: { createdAt: { lt: cutoff } },
      },
      select: { messageId: true },
    });
    return { from: cutoff, keptMessageIds: (kept ?? []).map((r) => r.messageId) };
  }

  /**
   * The answers that match the filters, on one ontology or, with null, on every
   * one. The list and the downloads read through it.
   */
  private async scopeOf(ontologyId: string | null, filters: AnswersFilters, history: HistoryWindow | null): Promise<Prisma.Sql> {
    const [rating, verifiedMessageIds] = await Promise.all([
      ratingScope(this.prisma, ontologyId, filters.rating),
      filters.verified ? this.verifiedQueries.verifiedMessageIds(ontologyId) : [],
    ]);
    return answersScopeSql({ ontologyId, history, filters, rating, verifiedMessageIds });
  }

  /** Answers in scope, newest first: `take` of them, or all. */
  private async readPage(scope: Prisma.Sql, take?: number, skip = 0): Promise<AnswerSummary[]> {
    const rows = await this.prisma.$queryRaw<AnswerRow[]>(answersListSql(scope, take === undefined ? undefined : { take, skip }));
    return this.summarise(rows ?? []);
  }

  /** One read each for the questions, names, feedback and verified queries of all rows. */
  private async summarise(rows: AnswerRow[]): Promise<AnswerSummary[]> {
    if (rows.length === 0) return [];
    const messageIds = rows.map((r) => r.messageId);
    const [questions, names, feedback, verifiedQueries] = await Promise.all([
      questionsOfAnswers(this.prisma, rows),
      this.namesOf(rows.map((r) => r.userId)),
      this.feedbackOf(messageIds),
      this.verifiedQueries.forMessages(messageIds),
    ]);
    return rows.map((row) =>
      toAnswerSummary(row, {
        question: questions.get(row.messageId),
        userName: names.get(row.userId) ?? null,
        feedback: feedback.get(row.messageId) ?? [],
        verifiedQuery: verifiedQueries.get(row.messageId),
      }),
    );
  }

  /** The feedback of each answer, newest first, without the comment. */
  private async feedbackOf(messageIds: string[]): Promise<Map<string, FeedbackFacts[]>> {
    const rows = await this.prisma.dataAgentAnswerFeedback.findMany({
      where: { messageId: { in: messageIds } },
      select: { messageId: true, rating: true, reason: true, reviewRequested: true, reviewStatus: true },
      orderBy: FEEDBACK_NEWEST_FIRST,
    });
    const out = new Map<string, FeedbackFacts[]>();
    for (const { messageId, ...facts } of rows ?? []) out.set(messageId, [...(out.get(messageId) ?? []), facts]);
    return out;
  }

  /** Every rating on an ontology by answer, newest first, without the comment. */
  private async ratingsOf(ontologyId: string): Promise<Map<string, InsightsRating[]>> {
    const rows = await this.prisma.dataAgentAnswerFeedback.findMany({
      where: { ontologyId },
      select: { messageId: true, rating: true, reason: true, reviewStatus: true, updatedAt: true },
      orderBy: FEEDBACK_NEWEST_FIRST,
    });
    const out = new Map<string, InsightsRating[]>();
    for (const { messageId, ...rating } of rows ?? []) {
      const known = out.get(messageId);
      if (known) known.push(rating);
      else out.set(messageId, [rating]);
    }
    return out;
  }

  /** The datasets of the ontology's semantic model; null when its document holds none that can be read. */
  private async modelDatasets(ontologyId: string): Promise<Array<{ name: string; source: string }> | null> {
    const ontology = await this.prisma.ontology.findUnique({
      where: { id: ontologyId },
      select: { semanticModel: { select: { model: true } } },
    });
    const datasets = datasetsOf(ontology?.semanticModel?.model);
    if (datasets.length === 0) return null;
    return datasets.map((d) => ({ name: d.name, source: typeof d.source === 'string' ? d.source : '' }));
  }

  private async namesOf(userIds: string[]): Promise<Map<string, string | null>> {
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(userIds)] } },
      select: { id: true, displayName: true, providerDisplayName: true },
    });
    return new Map((users ?? []).map((u) => [u.id, personName(u)]));
  }

  private async ontologiesOf(chatIds: string[]): Promise<Map<string, { id: string; name: string }>> {
    const chats = await this.prisma.dataChat.findMany({
      where: { id: { in: [...new Set(chatIds)] } },
      select: { id: true, ontology: { select: { id: true, name: true } } },
    });
    return new Map((chats ?? []).map((c) => [c.id, c.ontology]));
  }

  private async reviewedMessageIds(chatId: string): Promise<Set<string>> {
    const rows = await this.prisma.dataAgentAnswerReview.findMany({ where: { chatId }, select: { messageId: true } });
    return new Set((rows ?? []).map((r) => r.messageId));
  }

  private async assertOntology(ontologyId: string): Promise<void> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { id: true } });
    if (!ontology) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
  }

  private forbidden(): ForbiddenException {
    return new ForbiddenException(
      `Needs ${PERMISSIONS.DATA_AGENT_DIAGNOSTICS}, or ${PERMISSIONS.ONTOLOGIES_WRITE} for an answer with feedback or a review`,
    );
  }

  /** Ids, filters and counts only. A failed audit write never fails the request. */
  private async audit(
    actorUserId: string,
    action: 'data_agent.answers_listed' | 'data_agent.answer_viewed' | 'data_agent.answers_exported',
    targetType: 'ontology' | 'data_chat_message',
    targetId: string,
    meta: Prisma.InputJsonObject,
  ): Promise<void> {
    try {
      await this.prisma.auditEvent.create({ data: { actorUserId, action, targetType, targetId, meta } });
    } catch (err) {
      this.logger.warn(`Audit ${action} for ${targetType} ${targetId} not written (${err instanceof Error ? err.name : 'unknown error'})`);
    }
  }
}

/** The filters as an audit row holds them. All are codes, ids, times or a model name. */
function auditedFilters(filters: AnswersFilters) {
  return { ...auditFilters(filters), verified: filters.verified ?? null, savable: filters.savable ?? null, model: filters.model ?? null };
}
