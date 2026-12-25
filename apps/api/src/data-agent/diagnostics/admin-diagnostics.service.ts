import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { DiagnosticsExportService } from './diagnostics-export.service';
import { DiagnosticsService } from './diagnostics.service';
import {
  DIAGNOSTICS_CONTENT_TYPES,
  DIAGNOSTICS_MARKDOWN_SEPARATOR,
  type DiagnosticsFile,
} from './diagnostics-http';
import { renderBundleMarkdown } from './render-markdown';
import { deriveMode, deriveOutcome, type DiagnosticMode, type DiagnosticOutcome } from './outcome';
import { DIAGNOSTIC_SIGNAL_CODES, type DiagnosticSignalCode } from './types';
import type { DiagnosticBundle, DiagnosticBundleLevel } from './bundle.types';
import type { MessageDiagnosticsFormat } from './dto/diagnostics-query.dto';
import type {
  AdminDiagnosticsExportFormat,
  AdminDiagnosticsExportQuery,
  AdminDiagnosticsFilters,
  AdminDiagnosticsListQuery,
} from './dto/admin-diagnostics-query.dto';
import {
  diagnosticsCountSql,
  diagnosticsIdsSql,
  diagnosticsListSql,
  diagnosticsScopeSql,
  type DiagnosticsSummaryRow,
  type RatingScope,
} from './admin-diagnostics.sql';
import { totalPagesOf } from '../../common/utils/paging';

/** Most answers in one export; `X-Diagnostics-Truncated: true` when more match. */
export const ADMIN_DIAGNOSTICS_EXPORT_MAX = 500;

/**
 * One answer in the administrator list. Ids, times, codes and numbers only:
 * never a question, SQL, a prompt, an answer, a comment or any other free text.
 */
export interface DiagnosticsSummary {
  messageId: string;
  chatId: string;
  /** The owner of the chat. */
  userId: string;
  createdAt: Date;
  mode: DiagnosticMode;
  outcome: DiagnosticOutcome;
  status: string;
  tier: string | null;
  durationMs: number | null;
  llmCalls: number | null;
  /** Known only for Deep research answers, whose budget records it; null otherwise (the list prices no trace). */
  costUsd: number | null;
  /** `down` when any feedback on the answer is down, else `up` when any is up, else null. */
  rating: 'up' | 'down' | null;
  reviewRequested: boolean;
  /** The distinct signal codes of the answer, in the stored order. */
  signals: DiagnosticSignalCode[];
}

export interface DiagnosticsSummaryPage {
  items: DiagnosticsSummary[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** An export of many answers: the headers' figures and the body as chunks, one bundle each. */
export interface DiagnosticsExport {
  filename: string;
  contentType: string;
  /** Answers selected for the file (at most `ADMIN_DIAGNOSTICS_EXPORT_MAX`). */
  count: number;
  /** Answers that match the filters. */
  total: number;
  truncated: boolean;
  chunks: AsyncIterable<string>;
}

const SIGNAL_CODES = new Set<string>(DIAGNOSTIC_SIGNAL_CODES);
/** A tier is a name defined in code; anything else stored there is not shown. */
const CODE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;

const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/**
 * The administrator's view of every user's diagnostics on one ontology
 * (DIAG.4, #518; epic #514).
 *
 * The routes require `data_agent:diagnostics`; that is the access check, and
 * it is why `DiagnosticsService` is called with `authorisedAs:
 * 'administrator'`. This service scopes every read to the ontology of the
 * route and to chats that are not benchmark trial chats. It does not widen
 * `data_agent:read`: the traces route stays owner-only.
 *
 * Audit and logs hold ids, enumerated filter values, the level, the format
 * and counts: never a question, SQL, a prompt, a value or a bundle.
 */
@Injectable()
export class AdminDiagnosticsService {
  private readonly logger = new Logger(AdminDiagnosticsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly diagnostics: DiagnosticsService,
    private readonly exportService: DiagnosticsExportService,
  ) {}

  /** Summaries of the finished answers of the ontology, newest first. Not audited per call. */
  async list(ontologyId: string, query: AdminDiagnosticsListQuery): Promise<DiagnosticsSummaryPage> {
    await this.exportService.assertEnabled();
    await this.assertOntology(ontologyId);
    const started = Date.now();

    const scope = diagnosticsScopeSql(ontologyId, query, await this.ratingScope(ontologyId, query.rating));
    const [rows, counted] = await Promise.all([
      this.prisma.$queryRaw<DiagnosticsSummaryRow[]>(
        diagnosticsListSql(scope, query.pageSize, (query.page - 1) * query.pageSize),
      ),
      this.prisma.$queryRaw<Array<{ total: number }>>(diagnosticsCountSql(scope)),
    ]);
    const total = Number(counted?.[0]?.total ?? 0);
    const feedback = await this.feedbackOf((rows ?? []).map((r) => r.messageId));
    const items = (rows ?? []).map((row) => toSummary(row, feedback.get(row.messageId)));
    this.logger.log(
      `Diagnostics listed: ontology=${ontologyId} page=${query.page} pageSize=${query.pageSize} items=${items.length} total=${total} ms=${Date.now() - started}`,
    );
    return { items, total, page: query.page, pageSize: query.pageSize, totalPages: totalPagesOf(total, query.pageSize) };
  }

  /**
   * The bundles of the newest matching answers, at most
   * `ADMIN_DIAGNOSTICS_EXPORT_MAX`. Only ids are selected here; the bundles
   * are built in batches while the body is read, so memory does not grow with
   * the export. Audited before the first bundle is built.
   */
  async export(ontologyId: string, userId: string, query: AdminDiagnosticsExportQuery): Promise<DiagnosticsExport> {
    await this.exportService.assertEnabled();
    await this.assertOntology(ontologyId);

    const scope = diagnosticsScopeSql(ontologyId, query, await this.ratingScope(ontologyId, query.rating));
    const selected = await this.prisma.$queryRaw<Array<{ id: string }>>(
      diagnosticsIdsSql(scope, ADMIN_DIAGNOSTICS_EXPORT_MAX + 1),
    );
    const truncated = (selected ?? []).length > ADMIN_DIAGNOSTICS_EXPORT_MAX;
    const messageIds = (selected ?? []).slice(0, ADMIN_DIAGNOSTICS_EXPORT_MAX).map((r) => r.id);
    let total = messageIds.length;
    if (truncated) {
      const counted = await this.prisma.$queryRaw<Array<{ total: number }>>(diagnosticsCountSql(scope));
      total = Number(counted?.[0]?.total ?? total);
    }

    await this.audit(userId, 'data_agent.diagnostics_exported', 'ontology', ontologyId, {
      scope: 'ontology',
      ontologyId,
      level: query.level,
      format: query.format,
      count: messageIds.length,
      truncated,
      filters: auditFilters(query),
    });
    this.logger.log(
      `Diagnostics export started: ontology=${ontologyId} level=${query.level} format=${query.format} count=${messageIds.length} total=${total} truncated=${truncated}`,
    );

    return {
      filename: `diagnostics-ontology-${ontologyId}-${query.level}.${query.format}`,
      contentType: DIAGNOSTICS_CONTENT_TYPES[query.format],
      count: messageIds.length,
      total,
      truncated,
      chunks: this.renderChunks(ontologyId, messageIds, query.level, query.format),
    };
  }

  /** The bundle of one assistant message of a non-benchmark chat of this ontology; otherwise 404. */
  async exportMessage(
    ontologyId: string,
    messageId: string,
    userId: string,
    format: MessageDiagnosticsFormat,
    level: DiagnosticBundleLevel,
  ): Promise<DiagnosticsFile> {
    await this.exportService.assertEnabled();
    await this.assertOntology(ontologyId);
    const message = await this.prisma.dataChatMessage.findFirst({
      where: { id: messageId, role: 'assistant', chat: { ontologyId, benchmarkId: null } },
      select: { id: true, chatId: true },
    });
    if (!message) throw new NotFoundException('Message not found');

    const bundle = await this.diagnostics.getMessageBundle({
      chatId: message.chatId,
      authorisedAs: 'administrator',
      messageId,
      level,
    });
    const body = format === 'md' ? renderBundleMarkdown(bundle) : JSON.stringify(bundle, null, 2);
    await this.audit(userId, 'data_agent.diagnostics_viewed', 'data_chat_message', messageId, {
      ontologyId,
      messageId,
      chatId: message.chatId,
      level,
      format,
    });
    return { filename: `diagnostics-${messageId}-${level}.${format}`, contentType: DIAGNOSTICS_CONTENT_TYPES[format], body };
  }

  /** One chunk per bundle: a JSON line, or the Markdown of a bundle with the separator before all but the first. */
  private async *renderChunks(
    ontologyId: string,
    messageIds: readonly string[],
    level: DiagnosticBundleLevel,
    format: AdminDiagnosticsExportFormat,
  ): AsyncGenerator<string, void, void> {
    let written = 0;
    try {
      const bundles: AsyncIterable<DiagnosticBundle> = this.diagnostics.streamOntologyBundles({
        ontologyId,
        messageIds,
        level,
        authorisedAs: 'administrator',
      });
      for await (const bundle of bundles) {
        yield format === 'jsonl'
          ? `${JSON.stringify(bundle)}\n`
          : `${written > 0 ? DIAGNOSTICS_MARKDOWN_SEPARATOR : ''}${renderBundleMarkdown(bundle)}`;
        written++;
      }
    } catch (err) {
      // The headers are already sent: the download ends short. Ids and counts only in the log.
      this.logger.error(
        `Diagnostics export failed: ontology=${ontologyId} written=${written} of=${messageIds.length} error=${err instanceof Error ? err.name : 'unknown'}`,
      );
      throw err;
    }
  }

  /**
   * The rating filter as message ids, read through Prisma. The rating of a
   * message is `down` when any feedback on it is down, else `up` when any is
   * up. Ratings and ids only: never a comment.
   */
  private async ratingScope(ontologyId: string, rating: AdminDiagnosticsFilters['rating']): Promise<RatingScope> {
    if (!rating) return {};
    const rows = await this.prisma.dataAgentAnswerFeedback.findMany({
      where: { ontologyId, ...(rating === 'down' ? { rating: 'down' as const } : {}) },
      select: { messageId: true, rating: true },
    });
    const down = new Set<string>();
    const any = new Set<string>();
    for (const row of rows ?? []) {
      any.add(row.messageId);
      if (row.rating === 'down') down.add(row.messageId);
    }
    if (rating === 'none') return { exclude: [...any] };
    if (rating === 'down') return { include: [...down] };
    return { include: [...any].filter((id) => !down.has(id)) };
  }

  /** The summarised feedback of the listed messages: rating and "review requested" only. */
  private async feedbackOf(messageIds: string[]): Promise<Map<string, FeedbackSummary>> {
    const out = new Map<string, FeedbackSummary>();
    if (messageIds.length === 0) return out;
    const rows = await this.prisma.dataAgentAnswerFeedback.findMany({
      where: { messageId: { in: messageIds } },
      select: { messageId: true, rating: true, reviewRequested: true },
    });
    for (const row of rows ?? []) {
      const current = out.get(row.messageId) ?? { rating: null, reviewRequested: false };
      out.set(row.messageId, {
        rating: row.rating === 'down' || current.rating === 'down' ? 'down' : 'up',
        reviewRequested: current.reviewRequested || row.reviewRequested === true,
      });
    }
    return out;
  }

  private async assertOntology(ontologyId: string): Promise<void> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { id: true } });
    if (!ontology) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
  }

  /** Ids, enumerated values and counts only. A failed audit write never fails the download. */
  private async audit(
    userId: string,
    action: 'data_agent.diagnostics_exported' | 'data_agent.diagnostics_viewed',
    targetType: 'ontology' | 'data_chat_message',
    targetId: string,
    meta: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: { actorUserId: userId, action, targetType, targetId, meta: meta as Prisma.InputJsonValue },
      });
    } catch (err) {
      this.logger.warn(`Audit ${action} for ${targetType} ${targetId} not written: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/** The filters as the audit row holds them: every key present, null when not used. All are codes, ids or times. */
function auditFilters(filters: AdminDiagnosticsFilters) {
  return {
    from: filters.from ? filters.from.toISOString() : null,
    to: filters.to ? filters.to.toISOString() : null,
    outcome: filters.outcome ?? null,
    mode: filters.mode ?? null,
    rating: filters.rating ?? null,
    signal: filters.signal ?? null,
    userId: filters.userId ?? null,
  };
}

interface FeedbackSummary {
  rating: 'up' | 'down' | null;
  reviewRequested: boolean;
}

function toSummary(row: DiagnosticsSummaryRow, feedback?: FeedbackSummary): DiagnosticsSummary {
  const budget =
    row.budget && typeof row.budget === 'object' && !Array.isArray(row.budget) ? (row.budget as Record<string, unknown>) : null;
  const signals: DiagnosticSignalCode[] = [];
  for (const signal of Array.isArray(row.signals) ? row.signals : []) {
    const code = (signal as { code?: unknown } | null)?.code;
    if (typeof code === 'string' && SIGNAL_CODES.has(code) && !signals.includes(code as DiagnosticSignalCode)) {
      signals.push(code as DiagnosticSignalCode);
    }
  }
  const traceCount = Number(row.traceCount ?? 0);
  return {
    messageId: row.messageId,
    chatId: row.chatId,
    userId: row.userId,
    createdAt: row.createdAt,
    mode: deriveMode({ mode: row.deepResearch ? 'deep_research' : undefined }),
    outcome: deriveOutcome(row.status, { cannotAnswer: row.hasCannotAnswer === true, error: row.hasError === true }),
    status: row.status,
    tier: typeof row.tier === 'string' && CODE_NAME.test(row.tier) ? row.tier : null,
    durationMs: finite(row.durationMs),
    // As the bundle counts them: the stored count, else the trace rows that are left
    llmCalls: finite(row.llmCallCount) ?? (traceCount > 0 ? traceCount : null),
    costUsd: budget && budget.costKnown === true ? finite(budget.costUsd) : null,
    rating: feedback?.rating ?? null,
    reviewRequested: feedback?.reviewRequested === true,
    signals,
  };
}
