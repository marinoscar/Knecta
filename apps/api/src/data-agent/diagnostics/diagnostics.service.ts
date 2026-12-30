import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { resolveDataAgentSettings } from '../../common/schemas/settings.schema';
import { LlmService } from '../../llm/llm.service';
import { priceOverridesSchema, type PriceOverride } from '../../llm/pricing';
import { statedPrices, withBenchmarkPrices, withModelPrices, type RegisteredModelFacts } from '../../llm/registered-model-facts';
import { buildBundle, type BundleFeedbackInput, type BundleQuestionInput, type BundleReviewInput, type BundleTraceInput } from './build-bundle';
import { redactBundle, UNDECIDED_DIALECT } from './redact';
import { sqlDialectForDatabaseType } from '../../ontologies/verified-queries/verified-query-match';
import type { DiagnosticBundle, DiagnosticBundleLevel } from './bundle.types';
import { modelNamesOfDocument, NO_MODEL_NAMES, type ModelNames } from './error-info';
import { decideQuerySource } from '../../ontologies/verified-queries/verified-query-source';
import { MODEL_SOURCES_INCLUDE, toModelSources } from '../../semantic-models/sources/source-rows';

/**
 * Who the caller already authorised the read for. The service checks nothing:
 * the route does (#517: the chat owner; #518: `data_agent:diagnostics`).
 */
export type DiagnosticsAuthorisation = 'chat_owner' | 'administrator';

export interface DiagnosticsScope {
  /** The chat the caller has already been authorised to read diagnostics of. */
  chatId: string;
  /** Which check the caller made. Required so that no call site reads a chat without having decided. */
  authorisedAs: DiagnosticsAuthorisation;
}

export interface MessageBundleRequest extends DiagnosticsScope {
  messageId: string;
  level: DiagnosticBundleLevel;
}

export interface ChatBundlesRequest extends DiagnosticsScope {
  level: DiagnosticBundleLevel;
}

/**
 * Many answers of one ontology (#518). Only the administrator routes may ask:
 * the type admits no other authorisation.
 */
export interface OntologyBundlesRequest {
  /** The ontology the caller has already been authorised to read diagnostics of. */
  ontologyId: string;
  /** The assistant messages to build, in the order the bundles are wanted. */
  messageIds: readonly string[];
  level: DiagnosticBundleLevel;
  authorisedAs: 'administrator';
  /** Messages loaded and built together; `DIAGNOSTICS_BATCH_SIZE` when absent. */
  batchSize?: number;
}

/** Messages of an ontology export held in memory at once (with their traces). */
export const DIAGNOSTICS_BATCH_SIZE = 20;

/** Most value-index values loaded for one redaction, whatever the settings say. */
export const SENSITIVE_VALUES_HARD_CAP = 250_000;

interface ChatRow {
  id: string;
  ontologyId: string;
  ownerId: string;
  benchmarkId: string | null;
}

/** What every bundle of an ontology's chats needs. */
interface BundleContext {
  prices: PriceOverride[];
  /** Stated prices, by the model or the provider type that answered: read once per bundle or export. */
  facts: Map<string, Promise<RegisteredModelFacts[]>>;
  sensitiveValues: string[] | null;
  modelNames: ModelNames;
  /** Dialect of the ontology's connection; null when it is not known. */
  /** The dialect a reviewer's SQL is read in for its redaction (`RedactBundleOptions.connectionDialect`). */
  dialectOf: (sql: string | null | undefined) => string | null;
}

interface MessageRow {
  id: string;
  chatId: string;
  role: string;
  content: string;
  metadata: unknown;
  status: string;
  createdAt: Date;
}

/**
 * Builds diagnostic bundles from stored rows (DIAG.2, #516; epic #514).
 * Nothing is stored: a bundle is built on request.
 *
 * NO ACCESS CHECK HAPPENS HERE. Every method takes a `DiagnosticsScope` the
 * caller has already authorised (chat ownership, or the administrator
 * permission); a route must never pass a chat id it has not checked.
 *
 * Only assistant messages have a bundle. Logs hold ids, the level, counts and
 * timings: never a question, SQL, a prompt, a value or a bundle.
 */
@Injectable()
export class DiagnosticsService {
  private readonly logger = new Logger(DiagnosticsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly systemSettings?: SystemSettingsService,
    @Optional() private readonly llm?: LlmService,
  ) {}

  /** The bundle of one assistant message of an already authorised chat. 404 when the chat or message is unknown. */
  async getMessageBundle(request: MessageBundleRequest): Promise<DiagnosticBundle> {
    const started = Date.now();
    const chat = await this.loadChat(request.chatId);
    const message = (await this.prisma.dataChatMessage.findFirst({
      where: { id: request.messageId, chatId: chat.id, role: 'assistant' },
    })) as MessageRow | null;
    if (!message) throw new NotFoundException('Message not found');

    const question = (await this.prisma.dataChatMessage.findFirst({
      where: { chatId: chat.id, role: 'user', createdAt: { lte: message.createdAt } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, content: true, createdAt: true },
    })) as BundleQuestionInput | null;

    const context = await this.loadContext(chat.ontologyId, request.level);
    const bundle = await this.build(chat, message, question, context, request.level);
    this.logger.log(
      `Diagnostic bundle built: chat=${chat.id} message=${message.id} level=${request.level} as=${request.authorisedAs} ` +
        `llmCalls=${Array.isArray(bundle.llmCalls) ? bundle.llmCalls.length : 'purged'} ` +
        `sensitiveValues=${context.sensitiveValues === null ? 'unavailable' : context.sensitiveValues.length} ms=${Date.now() - started}`,
    );
    return bundle;
  }

  /** The bundles of every finished assistant message of an already authorised chat, oldest first. */
  async getChatBundles(request: ChatBundlesRequest): Promise<DiagnosticBundle[]> {
    const started = Date.now();
    const chat = await this.loadChat(request.chatId);
    const messages = (await this.prisma.dataChatMessage.findMany({
      where: { chatId: chat.id },
      orderBy: { createdAt: 'asc' },
    })) as MessageRow[];
    const context = await this.loadContext(chat.ontologyId, request.level);

    const bundles: DiagnosticBundle[] = [];
    let question: BundleQuestionInput | null = null;
    // Messages of one pair share their creation time: the user message is paired with the next assistant message
    const ordered = [...messages].sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.role === 'user' ? -1 : 0) - (b.role === 'user' ? -1 : 0),
    );
    for (const message of ordered) {
      if (message.role === 'user') {
        question = { id: message.id, content: message.content, createdAt: message.createdAt };
        continue;
      }
      // A message still being generated has nothing to diagnose yet
      if (message.role !== 'assistant' || message.status === 'generating') continue;
      bundles.push(await this.build(chat, message, question, context, request.level));
    }
    this.logger.log(
      `Diagnostic bundles built: chat=${chat.id} level=${request.level} as=${request.authorisedAs} bundles=${bundles.length} ` +
        `sensitiveValues=${context.sensitiveValues === null ? 'unavailable' : context.sensitiveValues.length} ms=${Date.now() - started}`,
    );
    return bundles;
  }

  /**
   * The bundles of assistant messages of one ontology, in the order of
   * `messageIds`, built in batches so that memory does not grow with the
   * export: the price overrides and the ontology's sensitive values are
   * loaded once, the messages, their questions, traces, feedback and reviews one batch
   * at a time. A message that is not a finished assistant message of a
   * non-benchmark chat of the ontology (or that was deleted meanwhile) is
   * left out.
   */
  async *streamOntologyBundles(request: OntologyBundlesRequest): AsyncGenerator<DiagnosticBundle, void, void> {
    const started = Date.now();
    const size = Math.max(1, Math.min(100, Math.floor(request.batchSize ?? DIAGNOSTICS_BATCH_SIZE)));
    let built = 0;
    let sensitive: string = 'not_loaded';
    try {
      if (request.messageIds.length === 0) return;
      const context = await this.loadContext(request.ontologyId, request.level);
      sensitive = context.sensitiveValues === null ? 'unavailable' : String(context.sensitiveValues.length);

      for (let offset = 0; offset < request.messageIds.length; offset += size) {
        const ids = request.messageIds.slice(offset, offset + size);
        const [rows, traces, feedback, reviews] = await Promise.all([
          this.prisma.dataChatMessage.findMany({
            where: {
              id: { in: [...ids] },
              role: 'assistant',
              status: { not: 'generating' },
              chat: { ontologyId: request.ontologyId, benchmarkId: null },
            },
            include: { chat: { select: { id: true, ontologyId: true, ownerId: true, benchmarkId: true } } },
          }) as Promise<Array<MessageRow & { chat: ChatRow }>>,
          this.prisma.llmTrace.findMany({ where: { messageId: { in: [...ids] } }, orderBy: { callIndex: 'asc' } }),
          this.prisma.dataAgentAnswerFeedback.findMany({ where: { messageId: { in: [...ids] } }, orderBy: { createdAt: 'asc' } }),
          this.prisma.dataAgentAnswerReview.findMany({ where: { messageId: { in: [...ids] } } }),
        ]);
        const byId = new Map((rows ?? []).map((r) => [r.id, r]));
        const tracesOf = groupByMessage(traces ?? []);
        const feedbackOf = groupByMessage(feedback ?? []);
        const reviewOf = new Map((reviews ?? []).map((r) => [r.messageId, r]));
        const found = ids.map((id) => byId.get(id)).filter((r): r is MessageRow & { chat: ChatRow } => !!r);
        const questions = await Promise.all(
          found.map(
            (message) =>
              this.prisma.dataChatMessage.findFirst({
                where: { chatId: message.chatId, role: 'user', createdAt: { lte: message.createdAt } },
                orderBy: { createdAt: 'desc' },
                select: { id: true, content: true, createdAt: true },
              }) as Promise<BundleQuestionInput | null>,
          ),
        );
        for (let i = 0; i < found.length; i++) {
          const message = found[i];
          const bundle = await this.build(message.chat, message, questions[i], context, request.level, {
            traces: tracesOf.get(message.id) ?? [],
            feedback: feedbackOf.get(message.id) ?? [],
            review: reviewOf.get(message.id) ?? null,
          });
          built++;
          yield bundle;
        }
      }
    } finally {
      // Also when the consumer stops early (a closed download)
      this.logger.log(
        `Diagnostic bundles built: ontology=${request.ontologyId} level=${request.level} as=${request.authorisedAs} ` +
          `requested=${request.messageIds.length} bundles=${built} batchSize=${size} sensitiveValues=${sensitive} ms=${Date.now() - started}`,
      );
    }
  }

  private async loadChat(chatId: string): Promise<ChatRow> {
    const chat = await this.prisma.dataChat.findUnique({
      where: { id: chatId },
      select: { id: true, ontologyId: true, ownerId: true, benchmarkId: true },
    });
    if (!chat) throw new NotFoundException('Chat not found');
    return chat;
  }

  /** The price overrides, the names of the semantic model and, for `shareable`, the values to remove. */
  private async loadContext(
    ontologyId: string,
    level: DiagnosticBundleLevel,
  ): Promise<BundleContext> {
    let settings: any = null;
    try {
      settings = this.systemSettings ? await this.systemSettings.getSettings() : null;
    } catch {
      this.logger.warn(`Diagnostics: system settings could not be read for ontology=${ontologyId}; using defaults`);
    }
    const parsedPrices = priceOverridesSchema.safeParse(settings?.benchmarks?.prices ?? []);
    const prices = parsedPrices.success ? parsedPrices.data : [];
    const { modelNames, dialectOf } = await this.loadModelNames(ontologyId);
    if (level !== 'shareable') return { prices, facts: new Map(), sensitiveValues: [], modelNames, dialectOf };
    return { prices, facts: new Map(), sensitiveValues: await this.loadSensitiveValues(ontologyId, settings), modelNames, dialectOf };
  }

  /**
   * Dataset, table and field names of the ontology's semantic model, for the
   * identifiers of an error (#544). None when the model cannot be read: an
   * error then has its category and code only. With them the SQL dialect of
   * the connection a statement runs on, for the redaction of a reviewer's SQL
   * (#545); unknown when several connections could be meant (#649).
   */
  private async loadModelNames(ontologyId: string): Promise<Pick<BundleContext, 'modelNames' | 'dialectOf'>> {
    try {
      const row = await this.prisma.ontology.findUnique({
        where: { id: ontologyId },
        select: { semanticModel: { select: { model: true, sources: MODEL_SOURCES_INCLUDE } } },
      });
      const model = row?.semanticModel?.model;
      const sources = toModelSources(row?.semanticModel?.sources);
      const dialects = new Set(sources.map((s) => sqlDialectForDatabaseType(s.dbType)));
      return {
        modelNames: modelNamesOfDocument(model),
        dialectOf: (sql) => {
          let [dialect] = dialects;
          if (dialects.size > 1) {
            const decision = sql ? decideQuerySource(model, sources, sql) : null;
            dialect = sqlDialectForDatabaseType(decision?.status === 'source' ? decision.source.dbType : null);
            if (dialect === 'generic') return UNDECIDED_DIALECT;
          }
          return !dialect || dialect === 'generic' ? null : dialect;
        },
      };
    } catch {
      this.logger.warn(`Diagnostics: the semantic model of ontology=${ontologyId} could not be read; errors will name no identifier`);
      return { modelNames: NO_MODEL_NAMES, dialectOf: () => null };
    }
  }

  /**
   * The value-index values of the chat's ontology, for redaction. Returns
   * null (redaction then removes every free text) when they cannot be read
   * or exceed the cap: an incomplete list would leave values in the bundle.
   * The values stay in memory for the request and are never logged.
   */
  private async loadSensitiveValues(ontologyId: string, settings: unknown): Promise<string[] | null> {
    const index = resolveDataAgentSettings((settings as any)?.dataAgent).valueIndex;
    const cap = Math.min(SENSITIVE_VALUES_HARD_CAP, Math.max(1, index.maxFieldsPerOntology * index.maxValuesPerField));
    try {
      const rows = await this.prisma.ontologyFieldValue.findMany({
        where: { ontologyId },
        select: { value: true },
        distinct: ['value'],
        take: cap + 1,
      });
      if (rows.length > cap) {
        this.logger.warn(`Diagnostics: value index of ontology=${ontologyId} exceeds ${cap} values; free text will be removed`);
        return null;
      }
      return rows.map((r) => r.value);
    } catch {
      this.logger.warn(`Diagnostics: value index of ontology=${ontologyId} could not be read; free text will be removed`);
      return null;
    }
  }

  /**
   * The prices of the calls of one answer: those stated for the models of the
   * provider that answered (#1389), then the settings. An answer that names no
   * registered model (a benchmark arm, the environment, an older one) takes
   * the provider its type stands for, after the settings.
   */
  private async pricesFor(metadata: unknown, traces: readonly BundleTraceInput[], context: BundleContext): Promise<PriceOverride[]> {
    const { llm } = this;
    const type = traces[0]?.provider;
    if (!llm || !type) return context.prices;
    const id = (metadata as { answerModel?: { id?: unknown } } | null)?.answerModel?.id;
    const key = typeof id === 'string' ? id : type;
    let read = context.facts.get(key);
    if (!read) {
      read = (typeof id === 'string' ? llm.modelFactsOfAnswer(id) : llm.modelFacts(type)).catch(() => {
        this.logger.warn('Diagnostics: the stated prices of the models could not be read; the settings and the built-in table are used');
        return [];
      });
      context.facts.set(key, read);
    }
    const facts = await read;
    return typeof id === 'string' ? withModelPrices(context.prices, facts) : withBenchmarkPrices(context.prices, statedPrices(facts));
  }

  private async build(
    chat: ChatRow,
    message: MessageRow,
    question: BundleQuestionInput | null,
    context: BundleContext,
    level: DiagnosticBundleLevel,
    /** The message's traces (call order), feedback and review when the caller loaded them for a batch. */
    loaded?: { traces: readonly BundleTraceInput[]; feedback: readonly BundleFeedbackInput[]; review: BundleReviewInput | null },
  ): Promise<DiagnosticBundle> {
    const [traces, feedback, review] = loaded
      ? [loaded.traces, loaded.feedback, loaded.review]
      : await Promise.all([
          this.prisma.llmTrace.findMany({ where: { messageId: message.id }, orderBy: { callIndex: 'asc' } }),
          this.prisma.dataAgentAnswerFeedback.findMany({ where: { messageId: message.id }, orderBy: { createdAt: 'asc' } }),
          this.prisma.dataAgentAnswerReview.findUnique({ where: { messageId: message.id } }),
        ]);
    const prices = await this.pricesFor(message.metadata, traces, context);
    const full = buildBundle({ message, chat, question, traces, feedback, review, prices, modelNames: context.modelNames, now: new Date() });
    if (level === 'full') return full;
    return redactBundle(full, {
      connectionDialect: context.dialectOf(full.review?.correctedSql as string | null | undefined),
      sensitiveValues:
        context.sensitiveValues === null ? null : [...context.sensitiveValues, ...literalsOfMessage(message.metadata)],
    });
  }
}

function groupByMessage<T extends { messageId: string | null }>(rows: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    if (!row.messageId) continue;
    const list = out.get(row.messageId);
    if (list) list.push(row);
    else out.set(row.messageId, [row]);
  }
  return out;
}

/**
 * Literals the message itself recorded as values of the data: the filter
 * values of its evidence (and of each research finding's), the literals an
 * empty-result repair changed and the dates the data covers. They are removed from free text like
 * value-index values.
 */
export function literalsOfMessage(metadata: unknown): string[] {
  const meta = metadata && typeof metadata === 'object' ? (metadata as Record<string, any>) : {};
  const out = new Set<string>();
  const add = (value: unknown) => {
    // `(expression)` is the evidence builder's placeholder for a filter with no literal
    if (typeof value !== 'string' || !value.trim() || value === '(expression)') return;
    out.add(value);
    // A list (`'a', 'b'`): each literal is a value of its own
    for (const m of value.matchAll(/'((?:[^']|'')+)'/g)) out.add(m[1].replace(/''/g, "'"));
  };
  const filters = (evidence: any) => {
    for (const f of Array.isArray(evidence?.filters) ? evidence.filters : []) add(f?.value);
  };
  // The dates the data covers (#855); the period asked for comes from the question and today
  const covered = (range: any) => {
    add(range?.min);
    add(range?.max);
  };
  const periods = (coverage: any) => {
    for (const f of Array.isArray(coverage?.filters) ? coverage.filters : []) covered(f?.covered);
  };
  periods(meta.periodCoverage);
  filters(meta.evidence);
  for (const finding of Array.isArray(meta.research?.report?.findings) ? meta.research.report.findings : []) filters(finding?.evidence);
  for (const step of Array.isArray(meta.stepResults) ? meta.stepResults : []) {
    for (const change of Array.isArray(step?.emptyResultProbe?.changes) ? step.emptyResultProbe.changes : []) {
      add(change?.from);
      add(change?.to);
    }
    for (const range of Array.isArray(step?.emptyResultProbe?.ranges) ? step.emptyResultProbe.ranges : []) covered(range);
    periods(step?.periodCoverage);
  }
  return [...out];
}
