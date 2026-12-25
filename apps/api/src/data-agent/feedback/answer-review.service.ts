import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { BusinessOntologyReadService } from '../../ontologies/business/business-ontology-read.service';
import { isReadOnlyViolation, validateReadOnly } from '../../connections/drivers/read-only-sql';
import { sqlDialectForDatabaseType } from '../../ontologies/verified-queries/verified-query-match';
import { decideQuerySource, sourceRefusal } from '../../ontologies/verified-queries/verified-query-source';
import { PutAnswerReviewDto } from './answer-review.dto';
import {
  AnswerReviewProblem,
  AnswerReviewView,
  BENCHMARK_CHAT_NO_REVIEW,
  REVIEW_INVALID,
  datasetNamesOf,
} from './answer-review.types';
import { MODEL_SOURCES_INCLUDE, toModelSources, type ModelSource } from '../../semantic-models/sources/source-rows';
import { QueryDatasets } from '../../semantic-models/sources/dataset-statement';
import { withQueryDatasets } from '../../semantic-models/sources/dataset-statement-discovery';
import { commitWithinBudget, transactionLimits } from '../../common/request-budget';

/** Longest check message returned to the reviewer. */
const MAX_MESSAGE_LENGTH = 1000;

/** A review write waits for a retention batch that holds the message; the default 5 s may not be enough. */
const WRITE_TRANSACTION = { maxWait: 5_000, timeout: 30_000 };

const VIEW_INCLUDE = {
  createdBy: { select: { id: true, displayName: true } },
  updatedBy: { select: { id: true, displayName: true } },
} satisfies Prisma.DataAgentAnswerReviewInclude;

type ReviewRow = Prisma.DataAgentAnswerReviewGetPayload<{ include: typeof VIEW_INCLUDE }>;

/** The part of the ontology the checks need. */
interface ReviewOntology {
  sources: ModelSource[];
  model: unknown;
}

/**
 * Answer reviews (DIAG2.3, #545): what the right answer was and why the
 * agent missed it, one row per assistant message, written by a user with
 * `ontologies:write`.
 *
 * - Access is that of the review queue and no wider: an answer can be
 *   reviewed when it has feedback (or already has a review).
 * - Corrected SQL goes through the read-only validator and the warehouse dry
 *   run, as a verified query does on save. It is never executed, no row is
 *   read or stored, and no model repairs it.
 * - It never creates or changes a verified query, a concept or a model.
 * - `keepTraces` exempts the answer from trace retention
 *   (`TraceRetentionService`). Every write takes the lock of the message row
 *   that a retention batch takes, so an answer is purged whole before the
 *   review is saved, or not at all.
 *
 * Logs and audit meta hold ids, the cause and outcome codes, counts and
 * booleans only: never the note, the SQL, a name, the question or a check
 * message (which can quote the SQL).
 */
@Injectable()
export class AnswerReviewService {
  private readonly logger = new Logger(AnswerReviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly discoveryService: DiscoveryService,
    private readonly businessRead: BusinessOntologyReadService,
  ) {}

  /** The review of an answer on this ontology. 404 when there is none. */
  async get(ontologyId: string, messageId: string): Promise<AnswerReviewView> {
    const row = await this.prisma.dataAgentAnswerReview.findFirst({
      where: { messageId, ontologyId, chat: { benchmarkId: null } },
      include: VIEW_INCLUDE,
    });
    if (!row) throw new NotFoundException('Review not found');
    return toAnswerReviewView(row);
  }

  /** The reviews of these messages, by message id, for the review queue. */
  async forMessages(messageIds: string[]): Promise<Map<string, AnswerReviewView>> {
    if (messageIds.length === 0) return new Map();
    const rows = await this.prisma.dataAgentAnswerReview.findMany({
      where: { messageId: { in: messageIds } },
      include: VIEW_INCLUDE,
    });
    return new Map((rows ?? []).map((r) => [r.messageId, toAnswerReviewView(r)]));
  }

  /** Create or replace the review of an answer (last write wins). */
  async put(ontologyId: string, messageId: string, userId: string, dto: PutAnswerReviewDto): Promise<AnswerReviewView> {
    const ontology = await this.requireOntology(ontologyId);
    const message = await this.requireReviewable(ontologyId, messageId);

    const wanted = {
      rootCause: dto.rootCause,
      expectedOutcome: dto.expectedOutcome ?? null,
      expectedDatasets: [...new Set(dto.expectedDatasets ?? [])],
      expectedConcepts: [...new Set(dto.expectedConcepts ?? [])],
      correctedSql: dto.correctedSql || null,
      note: dto.note || null,
      keepTraces: dto.keepTraces === true,
    };

    // The dry run can take long: it happens before the transaction, against the review as it is now
    const stored = await this.prisma.dataAgentAnswerReview.findUnique({
      where: { messageId },
      select: { expectedDatasets: true, expectedConcepts: true, correctedSql: true, correctedSqlCheckedAt: true },
    });
    const correctedSqlCheckedAt = await this.check(ontologyId, ontology, wanted, stored);

    const { row, keptBefore } = await commitWithinBudget(() => this.prisma.$transaction(async (tx) => {
      await this.lockMessage(tx, messageId);
      // Under the lock no other review write or retention batch touches this message
      const current = await tx.dataAgentAnswerReview.findUnique({
        where: { messageId },
        select: { keepTraces: true, keepTracesSetById: true, keepTracesSetAt: true },
      });
      const keep = !wanted.keepTraces
        ? { keepTracesSetById: null, keepTracesSetAt: null }
        : current?.keepTraces
          ? { keepTracesSetById: current.keepTracesSetById, keepTracesSetAt: current.keepTracesSetAt }
          : { keepTracesSetById: userId, keepTracesSetAt: new Date() };
      const fields = { ...wanted, ...keep, correctedSqlCheckedAt, updatedById: userId };
      await tx.dataAgentAnswerReview.upsert({
        where: { messageId },
        create: { messageId, chatId: message.chatId, ontologyId, createdById: userId, ...fields },
        update: fields,
      });
      const saved = await tx.dataAgentAnswerReview.findUniqueOrThrow({ where: { messageId }, include: VIEW_INCLUDE });
      return { row: saved, keptBefore: current?.keepTraces === true };
    }, transactionLimits(WRITE_TRANSACTION)));

    const ids = { reviewId: row.id, chatId: row.chatId, messageId, ontologyId };
    await this.audit(userId, 'data_agent.answer_reviewed', row.id, {
      ...ids,
      rootCause: row.rootCause,
      expectedOutcome: row.expectedOutcome,
      expectedDatasets: row.expectedDatasets.length,
      expectedConcepts: row.expectedConcepts.length,
      hasCorrectedSql: row.correctedSql !== null,
      hasNote: row.note !== null,
      keepTraces: row.keepTraces,
    });
    if (row.keepTraces !== keptBefore) {
      await this.audit(userId, row.keepTraces ? 'data_agent.traces_kept' : 'data_agent.traces_keep_removed', row.id, ids);
    }
    this.logger.log(`Answer review ${row.id} (${row.rootCause}) saved on message ${messageId}`);
    return toAnswerReviewView(row);
  }

  /** Remove the review; the answer's traces follow retention again. 404 when there is none. */
  async remove(ontologyId: string, messageId: string, userId: string): Promise<void> {
    const removed = await this.prisma.$transaction(async (tx) => {
      await this.lockMessage(tx, messageId);
      const row = await tx.dataAgentAnswerReview.findFirst({
        where: { messageId, ontologyId, chat: { benchmarkId: null } },
        select: { id: true, chatId: true, rootCause: true, keepTraces: true },
      });
      if (row) await tx.dataAgentAnswerReview.delete({ where: { id: row.id } });
      return row;
    }, WRITE_TRANSACTION);
    if (!removed) throw new NotFoundException('Review not found');

    const ids = { reviewId: removed.id, chatId: removed.chatId, messageId, ontologyId };
    await this.audit(userId, 'data_agent.answer_review_removed', removed.id, { ...ids, rootCause: removed.rootCause });
    if (removed.keepTraces) await this.audit(userId, 'data_agent.traces_keep_removed', removed.id, ids);
    this.logger.log(`Answer review ${removed.id} removed from message ${messageId}`);
  }

  // ─── Checks ───

  /**
   * Checks what changed since the stored review: a name or a SQL text that
   * was valid when it was stored does not block saving another field. Throws
   * 422 with every problem; returns `correctedSqlCheckedAt` of the row to write.
   */
  private async check(
    ontologyId: string,
    ontology: ReviewOntology,
    wanted: { expectedDatasets: string[]; expectedConcepts: string[]; correctedSql: string | null },
    stored: {
      expectedDatasets: string[];
      expectedConcepts: string[];
      correctedSql: string | null;
      correctedSqlCheckedAt: Date | null;
    } | null,
  ): Promise<Date | null> {
    const problems: AnswerReviewProblem[] = [];

    const newDatasets = wanted.expectedDatasets.filter((n) => !stored?.expectedDatasets.includes(n));
    if (newDatasets.length > 0) {
      const known = datasetNamesOf(ontology.model);
      for (const value of newDatasets) {
        if (!known.has(value)) problems.push({ field: 'expectedDatasets', code: 'UNKNOWN_DATASET', value });
      }
    }

    const newConcepts = wanted.expectedConcepts.filter((n) => !stored?.expectedConcepts.includes(n));
    if (newConcepts.length > 0) {
      const known = new Set(await this.businessRead.existingConceptNames(ontologyId, newConcepts));
      for (const value of newConcepts) {
        if (!known.has(value)) problems.push({ field: 'expectedConcepts', code: 'UNKNOWN_CONCEPT', value });
      }
    }

    let checkedAt: Date | null = null;
    if (wanted.correctedSql !== null) {
      if (stored && stored.correctedSql === wanted.correctedSql) checkedAt = stored.correctedSqlCheckedAt;
      else {
        const result = await this.checkSql(ontology, wanted.correctedSql);
        if ('problem' in result) problems.push(result.problem);
        else checkedAt = result.dryRun ? new Date() : null;
      }
    }

    if (problems.length > 0) {
      // The exception filter logs `message`, so it names nothing; the details go to the reviewer only
      throw new UnprocessableEntityException({
        code: REVIEW_INVALID,
        message: 'The review has names or SQL that did not pass the checks',
        details: { problems },
      });
    }
    return checkedAt;
  }

  /**
   * The read-only validator, then the warehouse dry run (`EXPLAIN` or the
   * engine's equivalent): the same two calls a verified query passes on save.
   * `dryRun` is false when the engine cannot dry-run the statement, or when it
   * does not tell which connection of the model it reads. SQL across
   * connections is refused: no one warehouse runs it.
   */
  private async checkSql(ontology: ReviewOntology, sql: string): Promise<{ dryRun: boolean } | { problem: AnswerReviewProblem }> {
    const problem = (code: Extract<AnswerReviewProblem, { field: 'correctedSql' }>['code'], error: unknown) => ({
      problem: { field: 'correctedSql' as const, code, message: clip(error instanceof Error ? error.message : String(error)) },
    });
    const decision = decideQuerySource(ontology.model, ontology.sources, sql);
    const readers = decision.status === 'source' ? [decision.source] : ontology.sources;
    let violation: unknown;
    const readOnly = readers.some(({ dbType }) => {
      try {
        validateReadOnly(sql, { dialect: sqlDialectForDatabaseType(dbType) });
        return true;
      } catch (error) {
        violation ??= error;
        return false;
      }
    });
    if (!readOnly) return problem('SQL_NOT_READ_ONLY', violation);
    if (decision.status === 'cross_source') return problem('SQL_CROSS_SOURCE', sourceRefusal(decision).message);
    if (decision.status !== 'source') return { dryRun: false };
    try {
      // SQL that names a query dataset is dry-run with the checked query of the dataset in front (#674)
      // Through the one boundary that sends such a statement: a refusal and a database error come back with names and codes only
      const discoveryService = withQueryDatasets(this.discoveryService, new QueryDatasets(ontology.model, ontology.sources));
      const { data } = await discoveryService.validateQuery(decision.source.connectionId, sql, decision.database);
      return data.ok ? { dryRun: data.skipped !== true } : problem('SQL_CHECK_FAILED', data.error);
    } catch (error) {
      return problem(isReadOnlyViolation(error) ? 'SQL_NOT_READ_ONLY' : 'SQL_CHECK_FAILED', error);
    }
  }

  // ─── Helpers ───

  private async requireOntology(ontologyId: string): Promise<ReviewOntology> {
    const ontology = await this.prisma.ontology.findUnique({
      where: { id: ontologyId },
      select: {
        id: true,
        semanticModel: { select: { model: true, sources: MODEL_SOURCES_INCLUDE } },
      },
    });
    if (!ontology) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
    const sources = toModelSources(ontology.semanticModel.sources);
    if (sources.length === 0) {
      throw new ConflictException({ code: 'MODEL_SOURCE_MISSING', message: 'The semantic model has no connection to read from' });
    }
    return { sources, model: ontology.semanticModel.model };
  }

  /** The finished answer of a non-benchmark chat on this ontology that is in the review queue (or already reviewed). */
  private async requireReviewable(ontologyId: string, messageId: string): Promise<{ chatId: string }> {
    const message = await this.prisma.dataChatMessage.findFirst({
      where: { id: messageId, chat: { ontologyId } },
      select: { chatId: true, role: true, status: true, chat: { select: { benchmarkId: true } } },
    });
    if (!message) throw new NotFoundException('Message not found');
    if (message.chat.benchmarkId) {
      throw new ConflictException({ code: BENCHMARK_CHAT_NO_REVIEW, message: 'Benchmark trial chats take no review' });
    }
    if (message.role !== 'assistant') throw new BadRequestException('Only an answer can be reviewed');
    if (message.status === 'generating') {
      throw new ConflictException({ code: 'MESSAGE_NOT_FINISHED', message: 'The answer is still being written' });
    }
    const [feedback, review] = await Promise.all([
      this.prisma.dataAgentAnswerFeedback.findFirst({ where: { messageId }, select: { id: true } }),
      this.prisma.dataAgentAnswerReview.findUnique({ where: { messageId }, select: { id: true } }),
    ]);
    // The same answer as an unknown message: the queue does not list it
    if (!feedback && !review) throw new NotFoundException('Message not found');
    return { chatId: message.chatId };
  }

  /** The lock a retention batch takes on the messages it purges. 404 when the message is gone. */
  private async lockMessage(tx: Prisma.TransactionClient, messageId: string): Promise<void> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM data_chat_messages WHERE id = ${messageId}::uuid FOR NO KEY UPDATE
    `;
    if (!rows?.length) throw new NotFoundException('Message not found');
  }

  /** Audit with ids, codes, counts and booleans only. A failed write is logged and never fails the request. */
  private async audit(actorUserId: string, action: string, targetId: string, meta: Record<string, unknown>): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: { actorUserId, action, targetType: 'answer_review', targetId, meta: meta as Prisma.InputJsonValue },
      });
    } catch (err) {
      // The error text can quote the statement: its class only
      this.logger.warn(`Audit ${action} for ${targetId} not written (${err instanceof Error ? err.name : 'unknown error'})`);
    }
  }
}

function clip(text: string): string {
  return text.length > MAX_MESSAGE_LENGTH ? `${text.slice(0, MAX_MESSAGE_LENGTH)}…` : text;
}

function toAnswerReviewView(row: ReviewRow): AnswerReviewView {
  const person = (p: { id: string; displayName: string | null } | null) => (p ? { id: p.id, displayName: p.displayName ?? null } : null);
  return {
    messageId: row.messageId,
    chatId: row.chatId,
    ontologyId: row.ontologyId,
    rootCause: row.rootCause,
    expectedOutcome: row.expectedOutcome,
    expectedDatasets: row.expectedDatasets,
    expectedConcepts: row.expectedConcepts,
    correctedSql: row.correctedSql,
    correctedSqlCheckedAt: row.correctedSqlCheckedAt,
    note: row.note,
    keepTraces: row.keepTraces,
    keepTracesSetAt: row.keepTracesSetAt,
    createdBy: person(row.createdBy),
    updatedBy: person(row.updatedBy),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
