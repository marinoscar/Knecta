import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { resolveDataAgentSettings } from '../../common/schemas/settings.schema';
import { priceOverridesSchema, type PriceOverride } from '../../llm/pricing';
import { buildBundle, type BundleQuestionInput } from './build-bundle';
import { redactBundle } from './redact';
import type { DiagnosticBundle, DiagnosticBundleLevel } from './bundle.types';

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

/** Most value-index values loaded for one redaction, whatever the settings say. */
export const SENSITIVE_VALUES_HARD_CAP = 250_000;

interface ChatRow {
  id: string;
  ontologyId: string;
  ownerId: string;
  benchmarkId: string | null;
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

    const context = await this.loadContext(chat, request.level);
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
    const context = await this.loadContext(chat, request.level);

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

  private async loadChat(chatId: string): Promise<ChatRow> {
    const chat = await this.prisma.dataChat.findUnique({
      where: { id: chatId },
      select: { id: true, ontologyId: true, ownerId: true, benchmarkId: true },
    });
    if (!chat) throw new NotFoundException('Chat not found');
    return chat;
  }

  /** What every bundle of the chat needs: the price overrides and, for `shareable`, the values to remove. */
  private async loadContext(
    chat: ChatRow,
    level: DiagnosticBundleLevel,
  ): Promise<{ prices: PriceOverride[]; sensitiveValues: string[] | null }> {
    let settings: any = null;
    try {
      settings = this.systemSettings ? await this.systemSettings.getSettings() : null;
    } catch {
      this.logger.warn(`Diagnostics: system settings could not be read for chat=${chat.id}; using defaults`);
    }
    const parsedPrices = priceOverridesSchema.safeParse(settings?.benchmarks?.prices ?? []);
    const prices = parsedPrices.success ? parsedPrices.data : [];
    if (level !== 'shareable') return { prices, sensitiveValues: [] };
    return { prices, sensitiveValues: await this.loadSensitiveValues(chat.ontologyId, settings) };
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

  private async build(
    chat: ChatRow,
    message: MessageRow,
    question: BundleQuestionInput | null,
    context: { prices: PriceOverride[]; sensitiveValues: string[] | null },
    level: DiagnosticBundleLevel,
  ): Promise<DiagnosticBundle> {
    const [traces, feedback] = await Promise.all([
      this.prisma.llmTrace.findMany({ where: { messageId: message.id }, orderBy: { callIndex: 'asc' } }),
      this.prisma.dataAgentAnswerFeedback.findMany({ where: { messageId: message.id }, orderBy: { createdAt: 'asc' } }),
    ]);
    const full = buildBundle({ message, chat, question, traces, feedback, prices: context.prices, now: new Date() });
    if (level === 'full') return full;
    return redactBundle(full, {
      sensitiveValues:
        context.sensitiveValues === null ? null : [...context.sensitiveValues, ...literalsOfMessage(message.metadata)],
    });
  }
}

/**
 * Literals the message itself recorded as values of the data: the filter
 * values of its evidence (and of each research finding's) and the literals an
 * empty-result repair changed. They are removed from free text like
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
  filters(meta.evidence);
  for (const finding of Array.isArray(meta.research?.report?.findings) ? meta.research.report.findings : []) filters(finding?.evidence);
  for (const step of Array.isArray(meta.stepResults) ? meta.stepResults : []) {
    for (const change of Array.isArray(step?.emptyResultProbe?.changes) ? step.emptyResultProbe.changes : []) {
      add(change?.from);
      add(change?.to);
    }
  }
  return [...out];
}
