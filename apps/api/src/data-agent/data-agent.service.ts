import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  GoneException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import type { PersonActor } from '../access/access-actor';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { PublicLinksDisabledException, SHARED_CHAT_UNAVAILABLE } from './public-links';
import { itemNotFound } from '../access/access-items';
import { AccessService } from '../access/access.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateChatDto } from './dto/create-chat.dto';
import { UpdateChatDto } from './dto/update-chat.dto';
import { ChatQueryDto } from './dto/chat-query.dto';
import { deriveLastAnswer } from './utils/derive-last-answer';
import { MESSAGES_OLDEST_FIRST } from './message-order';
import { AnswerEndedError, ChatDeletedError, whenChatGone } from './chat-deleted';
import { type AnswerEndStatus, SETUP_FAILURE_MESSAGE, type SetupFailureCode } from './answer-end';
import { liveAnswer } from './live-answers.service';
import { DataGapsService } from './agent/partial-answer/data-gaps.service';
import type { NeededConcepts } from './agent/partial-answer/partial-answer';
import { sharedGaps } from './agent/partial-answer/shared-gaps';
import { errorKind } from '../common/utils/error-kind';
import { CreatePreferenceDto } from './dto/create-preference.dto';
import { UpdatePreferenceDto } from './dto/update-preference.dto';
import {
  DataChat,
  DataChatMessage,
  DataChatShare,
  Ontology,
  Prisma,
} from '@prisma/client';
import { CollectedTrace } from './agent/types';
import { auditAnswerCompleted } from './answer-completed-audit';
import { AnswerUsageRecorder } from './usage/answer-usage.recorder';
import {
  OntologyAccessRemovedException,
  OntologyAvailabilityOptions,
  OntologyNotAvailableException,
  isOntologyAvailableForAgent,
  ontologyAccessOf,
} from './ontology-availability';
import { shareExecutedQueries } from './agent/executed-queries/recorder';
import { withoutModelId } from './diagnostics/without-model-id';
import { ModelChoiceService, type ModelChoice, type StoredModelChoice } from '../llm/model-choice.service';
import { chatForOwner, messageForOwner, storedChoice, type MessageForOwner } from './model-columns';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { resolveAccessSettings, resolveDataAgentSettings } from '../common/schemas/settings.schema';
import { type AgentMode } from './agent/research/types';
import { totalPagesOf } from '../common/utils/paging';

/** The owner of the chat, when it is not the person whose access counts: a benchmark trial chat belongs to the benchmark system user (ACC.7, #1381). */
interface ChatOwnerOption {
  ownerId?: string;
}

/** Options of `createMessagePair`: the availability bypass (benchmarks only) and the mode (DA4.15). */
export interface CreateMessageOptions extends OntologyAvailabilityOptions, ChatOwnerOption {
  /** Default `standard`. */
  mode?: AgentMode;
  /** The model the person chose for this question (#1393); absent: `ModelChoiceService` decides. */
  modelId?: string;
}

/**
 * Options of `createChat`. `benchmarkId` marks a chat the benchmark runner
 * creates (BM.8): such a chat never appears in a chat list or its counts.
 */
export interface CreateChatOptions extends OntologyAvailabilityOptions, ChatOwnerOption {
  benchmarkId?: string;
}

@Injectable()
export class DataAgentService {
  private readonly logger = new Logger(DataAgentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly access: AccessService,
    private readonly models: ModelChoiceService,
    @Optional() private readonly systemSettingsService?: SystemSettingsService,
    @Optional() private readonly usageRecorder?: AnswerUsageRecorder,
    @Optional() private readonly dataGaps?: DataGapsService,
  ) {}

  /**
   * Which Data Agent features are on, for any user who can use the Data Agent
   * (DA4.15): web search (global feature flag), suggestions, the diagnostics
   * downloads and rating an answer. Defaults when the settings cannot be read. Deep
   * research is always available, so it is not listed (#540).
   */
  async getFeatures(person: { permissions?: readonly string[] }): Promise<{
    webSearch: { enabled: boolean };
    suggestions: { enabled: boolean };
    /** Whether the diagnostics downloads are on (`dataAgent.diagnostics.enabled`; DIAG.3, #517). */
    diagnostics: { enabled: boolean };
    /** Whether an answer can be rated (`dataAgent.feedback.enabled`; ANS.4, #975). */
    feedback: { enabled: boolean };
    /** Whether question usage is shown: recorded, and Answers is on (QU.3, #1054). */
    usage: { enabled: boolean };
    /** Whether this person can make a public link to a chat now: the permission and the switch (ACC.8, #1382). */
    publicLinks: { enabled: boolean };
  }> {
    const defaults = resolveDataAgentSettings(undefined);
    try {
      const settings: any = this.systemSettingsService ? await this.systemSettingsService.getSettings() : null;
      const dataAgent = resolveDataAgentSettings(settings?.dataAgent);
      return {
        webSearch: { enabled: settings?.features?.['webSearchEnabled'] === true },
        suggestions: { enabled: dataAgent.suggestions.enabled },
        diagnostics: { enabled: dataAgent.diagnostics.enabled },
        feedback: { enabled: dataAgent.feedback.enabled },
        usage: { enabled: dataAgent.diagnostics.enabled && dataAgent.usage.enabled },
        publicLinks: {
          enabled: resolveAccessSettings(settings?.access).publicChatLinks.enabled && !!person.permissions?.includes(PERMISSIONS.DATA_AGENT_SHARE),
        },
      };
    } catch (error) {
      this.logger.warn(`Could not read Data Agent features, using defaults: ${(error as Error).message}`);
      return {
        webSearch: { enabled: false },
        suggestions: { enabled: defaults.suggestions.enabled },
        diagnostics: { enabled: defaults.diagnostics.enabled },
        feedback: { enabled: defaults.feedback.enabled },
        usage: { enabled: defaults.diagnostics.enabled && defaults.usage.enabled },
        publicLinks: { enabled: false },
      };
    }
  }

  /**
   * Whether the Data Agent may answer this person on an ontology. Every Data
   * Agent entry point (chat creation, message creation, the stream endpoint)
   * calls it, before any model or warehouse call. In this order:
   * - no access (ACC.7, #1381): 404, as for an unknown id, or 403
   *   `ONTOLOGY_ACCESS_REMOVED` with `ownChat`, where the person has the chat;
   * - switched off ("Available in the Data Agent", BM.2): 409 `ONTOLOGY_NOT_AVAILABLE`.
   * The other options are passed through untouched: only the benchmark runner may
   * set the bypass (see `ontology-availability.ts`).
   */
  async assertOntologyAvailableForAgent(
    person: PersonActor,
    ontologyId: string,
    { ownChat, ...options }: OntologyAvailabilityOptions & { ownChat?: boolean } = {},
  ): Promise<Ontology> {
    if (!(await this.access.levelOf(person, 'ontology', ontologyId))) {
      throw ownChat ? new OntologyAccessRemovedException() : itemNotFound('ontology', ontologyId);
    }

    const ontology = await this.prisma.ontology.findUnique({
      where: { id: ontologyId },
    });

    if (!ontology) {
      throw itemNotFound('ontology', ontologyId);
    }

    if (!isOntologyAvailableForAgent(ontology, options)) {
      throw new OntologyNotAvailableException();
    }

    return ontology;
  }

  /**
   * Create a new chat (validates that the person has the ontology, and that it
   * is available in the Data Agent and ready)
   */
  async createChat(
    data: CreateChatDto,
    person: PersonActor,
    options: CreateChatOptions = {},
  ) {
    const { ownerId = person.id, benchmarkId, ...availability } = options;
    const ontology = await this.assertOntologyAvailableForAgent(
      person,
      data.ontologyId,
      availability,
    );

    if (ontology.status !== 'ready') {
      throw new ConflictException('Ontology must be in ready status');
    }

    // Create chat (chats remain per-user)
    const chat = await this.prisma.dataChat.create({
      data: {
        name: data.name,
        ontologyId: data.ontologyId,
        ownerId,
        // Only a benchmark names a provider here; a person's model is decided per question (#1393)
        llmProvider: (benchmarkId && data.llmProvider) || null,
        ...(data.webSearchEnabled !== undefined && { webSearchEnabled: data.webSearchEnabled }),
        ...(benchmarkId ? { benchmarkId } : {}),
      },
    });

    this.logger.log(`Chat ${chat.id} created by user ${person.id}`);
    return chatForOwner(chat);
  }

  /**
   * List chats with pagination, search, filters. Only the caller's own chats,
   * never benchmark chats. Each item carries `lastAnswer` (HOME.8, #405). The
   * search text is never logged (`redactUrl` covers the request URL).
   */
  async findChats(query: ChatQueryDto, person: PersonActor) {
    const userId = person.id;
    const { page, pageSize, search, ontologyId, sortBy, sortOrder, mode } = query;
    const skip = (page - 1) * pageSize;

    // Build where clause. Benchmark chats (BM.8) are never listed or counted.
    const where: any = {
      ownerId: userId,
      benchmarkId: null,
    };

    if (search) {
      where.name = { contains: search, mode: 'insensitive' };
    }

    if (ontologyId) {
      where.ontologyId = ontologyId;
    }

    if (mode === 'deep_research') {
      where.id = { in: await this.findResearchChatIds(userId) };
    }

    // Execute query
    const [rows, total] = await Promise.all([
      this.prisma.dataChat.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { [sortBy]: sortOrder },
        include: {
          ontology: {
            select: {
              name: true,
              status: true,
              dataAgentEnabled: true,
            },
          },
          // HOME.8 (#405): the last assistant message of every chat on the page,
          // in this same query (no query per chat). Status and metadata only;
          // neither is returned, only the derived `lastAnswer`.
          messages: {
            where: { role: 'assistant' },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { status: true, metadata: true },
          },
        },
      }),
      this.prisma.dataChat.count({ where }),
    ]);

    const levels = await this.access.levelsOf(person, 'ontology', [...new Set(rows.map((chat) => chat.ontologyId))]);

    return {
      items: rows.map(({ messages, ...chat }) => ({
        ...chatForOwner(chat),
        ontologyAccess: ontologyAccessOf(levels.get(chat.ontologyId), chat.ontology),
        lastAnswer: deriveLastAnswer(messages?.[0] ?? null),
      })),
      total,
      page,
      pageSize,
      totalPages: totalPagesOf(total, pageSize),
    };
  }

  /**
   * Ids of the user's chats whose last assistant message is a Deep research run
   * (HOME.10, #452): its metadata carries `mode: 'deep_research'`, which every
   * research message has from its creation on (pending, claimed, ended; #348).
   * The same rule as `deriveLastAnswer`'s mode, in one query; reads ids and the
   * mode only, never message text.
   */
  private async findResearchChatIds(userId: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<Array<{ chat_id: string }>>(Prisma.sql`
      SELECT last.chat_id
      FROM (
        SELECT DISTINCT ON (m.chat_id) m.chat_id, m.metadata
        FROM data_chat_messages m
        JOIN data_chats c ON c.id = m.chat_id
        WHERE c.owner_id = ${userId}::uuid
          AND c.benchmark_id IS NULL
          AND m.role = 'assistant'
        ORDER BY m.chat_id, m.created_at DESC
      ) last
      WHERE last.metadata->>'mode' = 'deep_research'
         OR jsonb_typeof(last.metadata->'research') = 'object'
    `);
    return (rows ?? []).map((r) => r.chat_id);
  }

  /**
   * Get single chat by ID with all messages (ownership check)
   */
  async findChatById(
    id: string,
    userId: string,
  ): Promise<DataChat & { messages: MessageForOwner[]; ontology: Pick<Ontology, 'name' | 'status' | 'dataAgentEnabled'> }> {
    const chat = await this.prisma.dataChat.findFirst({
      where: {
        id,
        ownerId: userId,
      },
      include: {
        messages: {
          orderBy: MESSAGES_OLDEST_FIRST,
        },
        ontology: {
          select: {
            name: true,
            status: true,
            dataAgentEnabled: true,
          },
        },
      },
    });

    if (!chat) {
      throw new NotFoundException(`Chat with ID ${id} not found`);
    }

    return { ...chat, messages: chat.messages.map(messageForOwner) };
  }

  /**
   * A chat as its owner sees it, with whether they can still ask on its
   * ontology (ACC.7, #1381): `none` without access to it, `off` when it is
   * switched off or being deleted; and with `model`, what the next question runs
   * on when it names none (#1393), null when no registered model would.
   */
  async getOwnChat(id: string, person: PersonActor) {
    const chat = await this.findChatById(id, person.id);
    const level = await this.access.levelOf(person, 'ontology', chat.ontologyId);
    const ontologyAccess = ontologyAccessOf(level, chat.ontology);
    const next = chat.benchmarkId ? null : await this.models.decide(person, { chat });
    return {
      ...chatForOwner(chat),
      model: next?.model ?? null,
      ...(next?.notice ? { modelNotice: next.notice } : {}),
      ontologyAccess,
      messages: chat.messages.map((m) => ({ ...m, metadata: withoutModelId(m.metadata) })),
    };
  }

  /**
   * Rename a chat (ownership check)
   */
  async updateChat(
    id: string,
    data: UpdateChatDto,
    userId: string,
  ) {
    // Verify ownership
    const existing = await this.prisma.dataChat.findFirst({
      where: {
        id,
        ownerId: userId,
      },
    });

    if (!existing) {
      throw new NotFoundException(`Chat with ID ${id} not found`);
    }

    // Build update data
    const updateData: any = {
      updatedAt: new Date(),
    };

    if (data.name !== undefined) {
      updateData.name = data.name;
    }

    if (data.webSearchEnabled !== undefined) {
      updateData.webSearchEnabled = data.webSearchEnabled;
    }

    // Update chat
    const chat = await this.prisma.dataChat.update({
      where: { id },
      data: updateData,
    });

    this.logger.log(`Chat ${id} updated by user ${userId}`);
    return chatForOwner(chat);
  }

  /**
   * Delete a chat (ownership check)
   */
  async deleteChat(id: string, userId: string): Promise<void> {
    // Verify ownership
    const chat = await this.prisma.dataChat.findFirst({
      where: {
        id,
        ownerId: userId,
      },
    });

    if (!chat) {
      throw new NotFoundException(`Chat with ID ${id} not found`);
    }

    // Delete chat (messages cascade)
    await this.prisma.dataChat.delete({
      where: { id },
    });

    this.logger.log(`Chat ${chat.id} deleted by user ${userId}`);
  }

  /**
   * Create a user message and an assistant placeholder. The model of the answer
   * is decided here (#1393) and stored with both the answer and the chat; a
   * benchmark names its own. Checked in this order: the chat (404), access to
   * its ontology (403), its availability (409), the model (403).
   */
  async createMessagePair(
    chatId: string,
    content: string,
    person: PersonActor,
    options: CreateMessageOptions = {},
  ): Promise<Record<'userMessage' | 'assistantMessage', MessageForOwner>> {
    const { mode, modelId, ownerId = person.id, ...availability } = options;

    // Verify chat ownership
    const chat = await this.prisma.dataChat.findFirst({
      where: {
        id: chatId,
        ownerId,
      },
    });

    if (!chat) {
      throw new NotFoundException(`Chat with ID ${chatId} not found`);
    }

    // A chat on an ontology the person lost, or that is switched off, stays readable but takes no messages
    await this.assertOntologyAvailableForAgent(person, chat.ontologyId, { ...availability, ownChat: true });
    const deepResearch = mode === 'deep_research';

    const store = async (choice: ModelChoice | null) => {
      const [userMessage, assistantMessage] = await this.prisma.$transaction([
        this.prisma.dataChatMessage.create({
          data: {
            chatId,
            role: 'user',
            content,
            status: 'complete',
          },
        }),
        this.prisma.dataChatMessage.create({
          data: {
            chatId,
            role: 'assistant',
            content: '',
            status: 'generating',
            // The stream route reads the mode here; a Standard message keeps `{}` as before
            metadata: deepResearch ? { mode: 'deep_research' } : {},
            ...(choice ? { modelChoice: messageColumn(choice) } : {}),
          },
        }),
        this.prisma.dataChat.update({ where: { id: chatId }, data: { updatedAt: new Date(), ...(choice ? chatColumns(choice) : {}) } }),
      ]);
      return { userMessage: messageForOwner(userMessage), assistantMessage: messageForOwner(assistantMessage) };
    };

    // The chat can go in between, its ontology is being deleted (#747), and so can the model: then it is decided once more
    for (let again = false; ; again = true) {
      const choice = chat.benchmarkId ? null : await this.models.decide(person, { modelId, chat });
      const stored = await whenChatGone(() => store(choice), () => null);
      if (stored) {
        this.logger.log(`Message pair created in chat ${chatId}`);
        if (choice) await this.models.noteDefault(person.id, choice);
        return stored;
      }
      const modelGone = !again && !!choice?.model && !(await this.prisma.llmModel.count({ where: { id: choice.model.id } }));
      if (!modelGone) throw new NotFoundException(`Chat with ID ${chatId} not found`);
    }
  }

  /**
   * The model an answer starts on (#1393): the one stored with its message,
   * when the person can still use it now; else the next in the order, stored in
   * its place. Never refused: the question was accepted already.
   */
  async modelForAnswer(person: PersonActor, messageId: string): Promise<ModelChoice> {
    const message = await this.prisma.dataChatMessage.findUnique({
      where: { id: messageId },
      select: { modelChoice: true, chat: { select: { id: true, llmModelId: true, lastModelName: true, llmProvider: true } } },
    });
    if (!message) throw new ChatDeletedError();
    const { chat } = message;
    const stored = storedChoice(message.modelChoice);
    const choice = await this.models.confirm(person, chat, stored);
    if (stored && stored.id === (choice.model?.id ?? null) && !choice.lost) return choice;
    await whenChatGone<unknown>(
      () =>
        this.prisma.$transaction([
          this.prisma.dataChatMessage.updateMany({ where: { id: messageId }, data: { modelChoice: messageColumn(choice) } }),
          this.prisma.dataChat.updateMany({ where: { id: chat.id }, data: { updatedAt: new Date(), ...chatColumns(choice) } }),
        ]),
      () => undefined,
    );
    await this.models.noteDefault(person.id, choice);
    return choice;
  }

  /**
   * Update assistant message content and status. Every call ends the message,
   * so it also writes the `data_agent.answer_completed` audit event (DA4.18)
   * for chats that are not benchmark trial chats: this one place covers the
   * web stream and the MCP ask_question tool. What the answer used is recorded
   * after that, beside the caller (QU.3, #1054). `ChatDeletedError` when the chat
   * was deleted while the answer ran, `AnswerEndedError` when the answer has
   * ended already (#819): nothing is written.
   *
   * `needed` (BF.6): what the question needed. What of it has no data is added
   * to the stored message as `metadata.dataGaps`, also beside the caller.
   */
  async updateAssistantMessage(
    messageId: string,
    content: string,
    metadata: any,
    status: AnswerEndStatus,
    needed?: NeededConcepts,
  ): Promise<DataChatMessage> {
    const updated = await whenChatGone(
      () =>
        this.prisma.dataChatMessage.update({
          where: liveAnswer(messageId),
          data: { content, metadata, status },
          include: { chat: { select: { ownerId: true, ontologyId: true, benchmarkId: true } } },
        }),
      () => null,
    );
    if (updated === null) {
      const ended = await this.prisma.dataChatMessage.findUnique({ where: { id: messageId }, select: { status: true } });
      throw ended ? new AnswerEndedError(ended.status) : new ChatDeletedError();
    }
    const { chat, ...message } = (updated ?? {}) as DataChatMessage & {
      chat?: { ownerId: string; ontologyId: string; benchmarkId: string | null } | null;
    };

    this.logger.log(`Assistant message ${messageId} updated with status ${status}`);
    await auditAnswerCompleted(this.prisma, { messageId, status, metadata, chatId: message.chatId, chat: chat ?? null });
    if (chat) {
      // The stored metadata: the caller still holds its own object
      // Never rejects; the usage record waits for it, and nothing else does
      const dataGaps = needed && this.dataGaps?.record(chat.ontologyId, messageId, needed);
      void this.usageRecorder?.record({ messageId, chatId: message.chatId, ...chat, status, metadata: message.metadata, answeredAt: message.createdAt, ...(dataGaps ? { dataGaps } : {}) });
    }
    return message as DataChatMessage;
  }

  /**
   * Marks an answer that ended before it could be written as `failed`, with a
   * code (#817). Nothing is written over one that has ended. Never throws: the
   * caller reports the failure that brought it here.
   */
  async failAnswer(messageId: string, code: SetupFailureCode): Promise<void> {
    try {
      const message = await this.prisma.dataChatMessage.findUnique({ where: { id: messageId }, select: { metadata: true } });
      const { mode } = (message?.metadata ?? {}) as { mode?: string };
      await this.updateAssistantMessage(messageId, SETUP_FAILURE_MESSAGE[code], { ...(mode ? { mode } : {}), error: code }, 'failed');
    } catch (error) {
      if (error instanceof ChatDeletedError || error instanceof AnswerEndedError) return;
      this.logger.warn(`Could not store the failure of message ${messageId} (${errorKind(error)})`);
    }
  }

  /**
   * The activity of an answer that is being written (#817), only while it is:
   * it never replaces what the end of the answer stored. `claimed` stays, so
   * no second stream can start on it.
   */
  async storeActivity(messageId: string, mode: AgentMode, activity: readonly object[]): Promise<void> {
    await this.prisma.dataChatMessage.updateMany({
      where: liveAnswer(messageId),
      data: {
        metadata: {
          claimed: true,
          ...(mode === 'deep_research' ? { mode } : {}),
          activity: activity as unknown as Prisma.InputJsonArray,
        },
      },
    });
  }

  /**
   * `data_agent.answer_now` (DA4.15): ids and outcome only. A failed audit
   * write never fails the request.
   */
  async auditAnswerNow(userId: string, chatId: string, messageId: string, outcome: string): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: {
          actorUserId: userId,
          action: 'data_agent.answer_now',
          targetType: 'data_chat_message',
          targetId: messageId,
          meta: { chatId, messageId, outcome } as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      this.logger.warn(`Audit data_agent.answer_now for message ${messageId} not written: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** `data_agent.answer_stopped` (#817): ids only. A failed audit write never fails the request. */
  async auditAnswerStopped(userId: string, chatId: string, messageId: string): Promise<void> {
    await this.prisma.auditEvent
      .create({
        data: {
          actorUserId: userId,
          action: 'data_agent.answer_stopped',
          targetType: 'data_chat_message',
          targetId: messageId,
          meta: { chatId, messageId },
        },
      })
      .catch((error) => this.logger.warn(`Audit data_agent.answer_stopped for message ${messageId} not written (${errorKind(error)})`));
  }

  /**
   * Claim a message for processing (atomic, prevents duplicate execution).
   * With `chatId`, only a message of that chat.
   */
  async claimMessage(messageId: string, chatId?: string): Promise<boolean> {
    try {
      // Atomic update: only claim if not already claimed.
      // The message is created with metadata={} (Standard) or {mode:'deep_research'}
      // (DA4.15), so we check for those exact values. After claiming, metadata
      // gains claimed:true, so a second attempt won't match.
      // The first sign of life (#819); `LiveAnswersService` gives the next ones while the agent runs.
      const heartbeatAt = new Date();
      let result = await this.prisma.dataChatMessage.updateMany({
        where: {
          id: messageId,
          ...(chatId ? { chatId } : {}),
          status: 'generating',
          metadata: {
            equals: {},
          },
        },
        data: {
          metadata: {
            claimed: true,
          },
          heartbeatAt,
        },
      });
      if (result.count === 0) {
        result = await this.prisma.dataChatMessage.updateMany({
          where: { id: messageId, ...(chatId ? { chatId } : {}), status: 'generating', metadata: { equals: { mode: 'deep_research' } } },
          data: { metadata: { claimed: true, mode: 'deep_research' }, heartbeatAt },
        });
      }

      const claimed = result.count > 0;
      if (claimed) {
        this.logger.log(`Message ${messageId} claimed for processing`);
      } else {
        this.logger.warn(`Message ${messageId} already claimed or not in generating status`);
      }

      return claimed;
    } catch (error) {
      this.logger.error(`Failed to claim message ${messageId}`, error);
      return false;
    }
  }

  /**
   * The mode stored on a pending assistant message (DA4.15): `deep_research`
   * when the send-message call asked for it, else `standard`.
   */
  async getMessageMode(chatId: string, messageId: string): Promise<AgentMode> {
    const message = await this.prisma.dataChatMessage.findFirst({
      where: { id: messageId, chatId, role: 'assistant' },
      select: { metadata: true },
    });
    const meta = message?.metadata as { mode?: unknown } | null | undefined;
    return meta?.mode === 'deep_research' ? 'deep_research' : 'standard';
  }

  /**
   * Get all messages for a chat (no ownership check, caller must verify)
   */
  async getChatMessages(chatId: string): Promise<DataChatMessage[]> {
    return this.prisma.dataChatMessage.findMany({
      where: { chatId },
      orderBy: MESSAGES_OLDEST_FIRST,
    });
  }

  /**
   * Get the most recent user message in a chat.
   * Used by the stream controller to retrieve the question that triggered
   * an assistant placeholder, avoiding the non-deterministic positional
   * lookup that breaks when both messages share the same createdAt timestamp.
   */
  async getLastUserMessage(chatId: string): Promise<DataChatMessage | null> {
    return this.prisma.dataChatMessage.findFirst({
      where: { chatId, role: 'user' },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Persist LLM traces for a message (batch write)
   */
  async persistTraces(messageId: string, traces: CollectedTrace[]): Promise<void> {
    if (traces.length === 0) return;

    const data = traces.map((trace) => ({
      messageId,
      phase: trace.phase,
      callIndex: trace.callIndex,
      stepId: trace.stepId ?? null,
      // DA5.1: a streaming fallback is recorded on the row, never silent
      purpose: tracePurposeForRow(trace),
      provider: trace.provider,
      model: trace.model,
      temperature: trace.temperature ?? null,
      reasoningEffort: trace.reasoningEffort ?? null,
      structuredOutput: trace.structuredOutput,
      promptMessages: trace.promptMessages,
      responseContent: trace.responseContent,
      toolCalls: Array.isArray(trace.toolCalls) ? (trace.toolCalls as unknown as Prisma.InputJsonValue) : undefined,
      promptTokens: trace.promptTokens,
      completionTokens: trace.completionTokens,
      totalTokens: trace.totalTokens,
      startedAt: new Date(trace.startedAt),
      completedAt: new Date(trace.completedAt),
      durationMs: trace.durationMs,
      timeToFirstTokenMs: trace.timeToFirstTokenMs ?? null,
      error: trace.error ?? null,
      // DA5.1: the provider's reasoning summary (only with dataAgent.activity.reasoningSummary.enabled)
      reasoningSummary: trace.reasoningSummary ?? null,
    }));
    await whenChatGone<unknown>(
      () => this.prisma.llmTrace.createMany({ data }),
      () => this.logger.log(`LLM traces of message ${messageId} not kept: its chat was deleted`),
    );
  }

  /**
   * Get LLM traces for a message (ownership verified via chat)
   */
  async getMessageTraces(messageId: string, chatId: string, userId: string) {
    // Verify ownership through the chat
    const chat = await this.prisma.dataChat.findFirst({
      where: { id: chatId, ownerId: userId },
    });
    if (!chat) throw new NotFoundException('Chat not found');

    // Verify message belongs to chat
    const message = await this.prisma.dataChatMessage.findFirst({
      where: { id: messageId, chatId },
    });
    if (!message) throw new NotFoundException('Message not found');

    return this.listTracesForMessage(messageId);
  }

  /**
   * The LLM traces of one message in call order, with no access check.
   * Callers check access first: `getMessageTraces` (chat owner) and the
   * benchmark trial traces route (`benchmarks:read` + `data_agent:read`, chat
   * of that benchmark). Traces hold prompts, which can hold value-index
   * values: never log them.
   */
  async listTracesForMessage(messageId: string) {
    return this.prisma.llmTrace.findMany({
      where: { messageId },
      orderBy: { callIndex: 'asc' },
    });
  }

  // ─── Preferences CRUD ───

  async getPreferences(userId: string, ontologyId?: string, scope?: string) {
    const where: any = { userId };

    if (scope === 'global') {
      where.ontologyId = null;
    } else if (scope === 'ontology' && ontologyId) {
      where.ontologyId = ontologyId;
    } else if (ontologyId) {
      // 'all' scope with ontologyId: return global + that ontology's prefs
      where.OR = [
        { ontologyId: null },
        { ontologyId },
      ];
    }
    // If no ontologyId and scope is 'all', return everything for the user

    return this.prisma.dataAgentPreference.findMany({
      where,
      orderBy: [{ ontologyId: 'asc' }, { key: 'asc' }],
    });
  }

  async getEffectivePreferences(
    userId: string,
    ontologyId: string,
  ): Promise<Array<{ key: string; value: string; source: string }>> {
    // Get both global (ontologyId=null) and ontology-scoped preferences.
    // Ontology-scoped overrides global for the same key.
    const prefs = await this.prisma.dataAgentPreference.findMany({
      where: {
        userId,
        OR: [
          { ontologyId: null },
          { ontologyId },
        ],
      },
    });

    const map = new Map<string, { key: string; value: string; source: string }>();
    // Globals first (so ontology-scoped can override)
    for (const p of prefs.filter((p) => !p.ontologyId)) {
      map.set(p.key, { key: p.key, value: p.value, source: p.source });
    }
    // Ontology-scoped override
    for (const p of prefs.filter((p) => p.ontologyId)) {
      map.set(p.key, { key: p.key, value: p.value, source: p.source });
    }
    return [...map.values()];
  }

  /** What a person saves for themselves. A preference of one ontology needs access to it (ACC.7, #1381). */
  async savePreference(person: PersonActor, dto: CreatePreferenceDto) {
    if (dto.ontologyId) await this.access.assert(person, 'ontology', dto.ontologyId, 'use');
    return this.createPreference(person.id, dto);
  }

  /** Stores a preference. Also for the agent, which learns one from an answer it has just given. */
  async createPreference(userId: string, dto: CreatePreferenceDto) {
    if (dto.ontologyId) {
      // When ontologyId is provided, use upsert with composite unique
      return this.prisma.dataAgentPreference.upsert({
        where: {
          user_ontology_key_unique: {
            userId,
            ontologyId: dto.ontologyId,
            key: dto.key,
          },
        },
        update: {
          value: dto.value,
          source: dto.source || 'manual',
        },
        create: {
          userId,
          ontologyId: dto.ontologyId,
          key: dto.key,
          value: dto.value,
          source: dto.source || 'manual',
        },
      });
    }

    // When ontologyId is null (global preference), find existing and update or create
    const existing = await this.prisma.dataAgentPreference.findFirst({
      where: { userId, ontologyId: null, key: dto.key },
    });

    if (existing) {
      return this.prisma.dataAgentPreference.update({
        where: { id: existing.id },
        data: {
          value: dto.value,
          source: dto.source || 'manual',
        },
      });
    }

    return this.prisma.dataAgentPreference.create({
      data: {
        userId,
        ontologyId: null,
        key: dto.key,
        value: dto.value,
        source: dto.source || 'manual',
      },
    });
  }

  async updatePreference(id: string, person: PersonActor, dto: UpdatePreferenceDto) {
    const pref = await this.prisma.dataAgentPreference.findFirst({
      where: { id, userId: person.id },
    });
    if (!pref) {
      throw new NotFoundException('Preference not found');
    }
    if (pref.ontologyId) await this.access.assert(person, 'ontology', pref.ontologyId, 'use');

    return this.prisma.dataAgentPreference.update({
      where: { id },
      data: { value: dto.value },
    });
  }

  async deletePreference(id: string, userId: string): Promise<void> {
    const pref = await this.prisma.dataAgentPreference.findFirst({
      where: { id, userId },
    });
    if (!pref) {
      throw new NotFoundException('Preference not found');
    }

    await this.prisma.dataAgentPreference.delete({ where: { id } });
  }

  async clearPreferences(userId: string, ontologyId?: string): Promise<void> {
    const where: any = { userId };
    if (ontologyId) {
      where.ontologyId = ontologyId;
    }
    await this.prisma.dataAgentPreference.deleteMany({ where });
  }

  // ─── Chat Share CRUD ───

  /** `access.publicChatLinks.enabled`, read from PostgreSQL each time: turned off, it closes the links on every API server at once. */
  private async publicLinksOn(): Promise<boolean> {
    return (await this.systemSettingsService?.getAccessSettings())?.publicChatLinks.enabled === true;
  }

  /**
   * Build the public share URL from a token.
   */
  private buildShareUrl(shareToken: string): string {
    const appUrl = this.configService.get<string>('APP_URL') || 'http://localhost:8319';
    return `${appUrl}/share/${shareToken}?showInsights=true`;
  }

  /**
   * Format a DataChatShare record into a consistent share-response shape.
   */
  private formatShareResponse(share: DataChatShare) {
    return {
      id: share.id,
      shareToken: share.shareToken,
      shareUrl: this.buildShareUrl(share.shareToken),
      expiresAt: share.expiresAt,
      isActive: share.isActive,
      viewCount: share.viewCount,
      createdAt: share.createdAt,
    };
  }

  /**
   * Create a share link for a chat (idempotent — returns existing active share if one exists).
   * Refused in this order, after the permission: a chat that is not the
   * person's (404), public links off (403 `PUBLIC_LINKS_DISABLED`), no access to
   * its ontology any more (403 `ONTOLOGY_ACCESS_REMOVED`).
   */
  async createShare(chatId: string, person: PersonActor, expiresInDays?: number) {
    const userId = person.id;
    // Verify ownership
    const chat = await this.prisma.dataChat.findFirst({
      where: { id: chatId, ownerId: userId },
    });
    if (!chat) {
      throw new NotFoundException('Chat not found');
    }

    if (!(await this.publicLinksOn())) throw new PublicLinksDisabledException();
    if (!(await this.access.levelOf(person, 'ontology', chat.ontologyId))) throw new OntologyAccessRemovedException();

    // Return existing active share (idempotent)
    const existing = await this.prisma.dataChatShare.findFirst({
      where: { chatId, isActive: true },
    });
    if (existing) {
      this.logger.log(`Returning existing share for chat ${chatId}`);
      return this.formatShareResponse(existing);
    }

    // Generate a cryptographically-random token
    const shareToken = randomBytes(32).toString('base64url');

    // Calculate optional expiry
    const expiresAt = expiresInDays
      ? new Date(Date.now() + expiresInDays * 86_400_000)
      : null;

    const share = await this.prisma.dataChatShare.create({
      data: {
        chatId,
        shareToken,
        createdById: userId,
        expiresAt,
        isActive: true,
      },
    });

    this.logger.log(`Share created for chat ${chatId} by user ${userId}`);
    return this.formatShareResponse(share);
  }

  /**
   * Return the active share for a chat, or null if none exists.
   */
  async getShareStatus(chatId: string, userId: string) {
    // Verify ownership
    const chat = await this.prisma.dataChat.findFirst({
      where: { id: chatId, ownerId: userId },
    });
    if (!chat) {
      throw new NotFoundException('Chat not found');
    }

    const share = await this.prisma.dataChatShare.findFirst({
      where: { chatId, isActive: true },
    });
    if (!share) {
      return null;
    }

    return this.formatShareResponse(share);
  }

  /**
   * Revoke the active share for a chat.
   */
  async revokeShare(chatId: string, userId: string): Promise<void> {
    // Verify ownership
    const chat = await this.prisma.dataChat.findFirst({
      where: { id: chatId, ownerId: userId },
    });
    if (!chat) {
      throw new NotFoundException('Chat not found');
    }

    const share = await this.prisma.dataChatShare.findFirst({
      where: { chatId, isActive: true },
    });
    if (!share) {
      throw new NotFoundException('No active share found');
    }

    await this.prisma.dataChatShare.update({
      where: { id: share.id },
      data: { isActive: false },
    });

    this.logger.log(`Share revoked for chat ${chatId} by user ${userId}`);
  }

  /**
   * Return sanitized chat data for a public share token (no auth required).
   * 404 for an unknown token. A link that is revoked, expired or switched off,
   * or whose chat's owner is disabled or no longer has the ontology, is 410 with
   * one message, so the answer does not say which; it counts no view.
   */
  async getSharedChat(shareToken: string) {
    const share = await this.prisma.dataChatShare.findFirst({
      where: { shareToken },
      include: {
        chat: {
          select: {
            ontologyId: true,
            owner: { select: { id: true, isActive: true, userRoles: { select: { role: { select: { name: true } } } } } },
          },
        },
      },
    });

    if (!share) {
      throw new NotFoundException('Share not found');
    }

    const { owner, ontologyId } = share.chat;
    const open =
      share.isActive &&
      !(share.expiresAt && share.expiresAt < new Date()) &&
      owner.isActive &&
      (await this.publicLinksOn()) &&
      (await this.access.levelOf({ id: owner.id, roles: owner.userRoles.map(({ role }) => role.name) }, 'ontology', ontologyId)) !== null;
    if (!open) throw new GoneException(SHARED_CHAT_UNAVAILABLE);

    // Increment view count asynchronously (fire-and-forget, non-blocking)
    this.prisma.dataChatShare
      .update({ where: { id: share.id }, data: { viewCount: { increment: 1 } } })
      .catch((err) => this.logger.warn(`Failed to increment view count for share ${share.id}`, err));

    const chat = await this.prisma.dataChat.findUnique({
      where: { id: share.chatId },
      // Only what the share view returns is loaded: a new column is not part of it until it is added here
      select: {
        name: true,
        messages: {
          orderBy: MESSAGES_OLDEST_FIRST,
          select: {
            role: true,
            content: true,
            status: true,
            createdAt: true,
            metadata: true,
            llmTraces: {
              orderBy: { callIndex: 'asc' },
              select: SHARED_TRACE_SELECT,
            },
          },
        },
        ontology: { select: { name: true } },
      },
    });

    if (!chat) {
      throw new NotFoundException('Chat not found');
    }

    return {
      chatName: chat.name,
      ontologyName: chat.ontology?.name ?? null,
      sharedAt: share.createdAt.toISOString(),
      messages: chat.messages.map((m) => this.sanitizeMessageForShare(m)),
    };
  }

  /**
   * Strip sensitive fields from a message before returning it in a public share response.
   * Keeps: role, content, status, createdAt, a safe subset of metadata, and the
   * `SHARED_TRACE_SELECT` fields of each trace.
   */
  private sanitizeMessageForShare(message: SharedMessageRow) {
    const raw = (message.metadata ?? {}) as Record<string, any>;

    // Strip yaml and notes from joinPlan (keep only relevantDatasets name+description and joinPaths)
    let joinPlan: any = undefined;
    if (raw.joinPlan) {
      const jp = raw.joinPlan;
      joinPlan = {
        relevantDatasets: Array.isArray(jp.relevantDatasets)
          ? jp.relevantDatasets.map(
              ({ name, description }: { name?: string; description?: string; [key: string]: any }) => ({
                name,
                description,
              }),
            )
          : [],
        joinPaths: jp.joinPaths ?? [],
      };
    }

    const safeMetadata: Record<string, any> = {};

    if (raw.plan !== undefined) safeMetadata.plan = raw.plan;
    if (joinPlan !== undefined) safeMetadata.joinPlan = joinPlan;
    // #649: the rows read from one connection to be joined are not the answer; only the joined result is shared
    if (raw.stepResults !== undefined) {
      safeMetadata.stepResults = Array.isArray(raw.stepResults)
        ? raw.stepResults
            .filter((r: any) => r?.partOf === undefined)
            // #855: the dates a dataset covers are shared only where the answer and its caveats state them
            .map((r: any) => {
              if (!r?.periodCoverage) return r;
              const { periodCoverage: _coverage, ...kept } = r;
              return kept;
            })
        : raw.stepResults;
    }
    if (raw.verificationReport !== undefined) safeMetadata.verificationReport = raw.verificationReport;
    if (raw.dataLineage !== undefined) safeMetadata.dataLineage = raw.dataLineage;
    if (raw.cannotAnswer !== undefined) safeMetadata.cannotAnswer = raw.cannotAnswer;
    // Missing items (BF.6): names, titles and definitions only; `dataGaps` with a refusal only
    Object.assign(safeMetadata, sharedGaps(raw));
    // Evidence receipt (DA4.4): kept without ids, timings or who verified a query
    const evidence = shareEvidence(raw.evidence);
    if (evidence) safeMetadata.evidence = evidence;
    // Executed queries (DA4.20): sql, kind, origin and row count; no ids or timings
    const executedQueries = shareExecutedQueries(raw.executedQueries);
    if (executedQueries) safeMetadata.executedQueries = executedQueries;
    if (raw.caveats !== undefined) safeMetadata.caveats = raw.caveats;
    // The model by its display name (#1393): no id, no provider, no notice about what the owner may use
    if (typeof raw.answerModel?.name === 'string') safeMetadata.answerModel = { name: raw.answerModel.name };
    if (raw.durationMs !== undefined) safeMetadata.durationMs = raw.durationMs;
    if (raw.revisionsUsed !== undefined) safeMetadata.revisionsUsed = raw.revisionsUsed;
    // Deep research (DA4.15; DATA_AGENT_RESEARCH.md section 9): the report and read-only evidence, no ids, timings, cost or limits
    if (raw.mode === 'deep_research') safeMetadata.mode = 'deep_research';
    const research = shareResearch(raw.research);
    if (research) safeMetadata.research = research;

    return {
      role: message.role,
      content: message.content,
      status: message.status,
      createdAt: message.createdAt,
      metadata: safeMetadata,
      traces: (message.llmTraces ?? []).map(shareTrace),
    };
  }
}

const messageColumn = ({ model, notice }: ModelChoice) =>
  ({ id: model?.id ?? null, name: model?.name ?? null, ...(notice ? { notice } : {}) }) satisfies StoredModelChoice as unknown as Prisma.InputJsonObject;

/** Empty without a registered model: the chat goes on as one from before. */
const chatColumns = ({ model }: ModelChoice) => ({ llmModelId: model?.id ?? null, lastModelName: model?.name ?? null });

/**
 * The fields of an LLM trace in the public share view: which step called which
 * model, its token counts and its timing. The query loads these columns and
 * `shareTrace` returns these fields; every other column (prompts, replies,
 * tool calls, errors, reasoning, settings, ids) stays with the trace routes.
 */
export const SHARED_TRACE_SELECT = {
  callIndex: true,
  phase: true,
  stepId: true,
  purpose: true,
  provider: true,
  model: true,
  promptTokens: true,
  completionTokens: true,
  totalTokens: true,
  durationMs: true,
  timeToFirstTokenMs: true,
} as const satisfies Prisma.LlmTraceSelect;

type SharedTrace = Prisma.LlmTraceGetPayload<{ select: typeof SHARED_TRACE_SELECT }>;

/** What `sanitizeMessageForShare` reads of a message. */
type SharedMessageRow = Pick<DataChatMessage, 'role' | 'content' | 'status' | 'createdAt' | 'metadata'> & {
  llmTraces?: SharedTrace[];
};

/** One trace of the public share view: the `SHARED_TRACE_SELECT` fields only, whatever the row holds. */
export function shareTrace(trace: SharedTrace): SharedTrace {
  return {
    callIndex: trace.callIndex,
    phase: trace.phase,
    stepId: trace.stepId,
    purpose: trace.purpose,
    provider: trace.provider,
    model: trace.model,
    promptTokens: trace.promptTokens,
    completionTokens: trace.completionTokens,
    totalTokens: trace.totalTokens,
    durationMs: trace.durationMs,
    timeToFirstTokenMs: trace.timeToFirstTokenMs,
  };
}

/**
 * The evidence of a message for the public share view (DA4.4): every id
 * (`queryId`, the verified query id), `executedAt` and the name of who
 * verified a query are dropped; the rest is kept. Null when there is none.
 */
export function shareEvidence(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { queries, verifiedQuery, ...rest } = raw as Record<string, any>;
  const out: Record<string, unknown> = { ...rest };
  if (Array.isArray(queries)) {
    out.queries = queries.map((q: Record<string, unknown>) => {
      const { queryId: _id, executedAt: _at, ...kept } = q ?? {};
      return kept;
    });
  }
  if (verifiedQuery && typeof verifiedQuery === 'object') {
    out.verifiedQuery = { question: verifiedQuery.question ?? null, verifiedAt: verifiedQuery.verifiedAt ?? null };
  }
  return out;
}

/**
 * `metadata.research` of a Deep research message for the public share view
 * (DA4.15; DATA_AGENT_RESEARCH.md section 9). Kept: the brief's
 * interpretation, concepts, sub-question texts and `noData`; the report's
 * answer, findings (statement, status, reason, columns, row count, chart,
 * evidence without ids or timings), unanswered parts, assumptions and
 * `stoppedBy`. Dropped: every id, timings, token usage, cost, limits,
 * reflections, located internals and budget. Null when there is none.
 */
export function shareResearch(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, any>;
  const out: Record<string, unknown> = {};
  const brief = r.brief;
  if (brief && typeof brief === 'object') {
    out.brief = {
      interpretation: typeof brief.interpretation === 'string' ? brief.interpretation : '',
      concepts: Array.isArray(brief.concepts)
        ? brief.concepts.map((c: any) => ({
            name: c?.name,
            displayName: c?.displayName,
            role: c?.role,
            status: c?.status,
            definition: c?.definition ?? null,
            source: c?.source,
          }))
        : [],
      subQuestions: Array.isArray(brief.subQuestions) ? brief.subQuestions.map((sq: any) => ({ text: sq?.text, purpose: sq?.purpose })) : [],
      noData: Array.isArray(brief.noData) ? brief.noData : [],
    };
  }
  const report = r.report;
  if (report && typeof report === 'object') {
    out.report = {
      answer: typeof report.answer === 'string' ? report.answer : '',
      findings: Array.isArray(report.findings)
        ? report.findings.map((f: any) => ({
            statement: f?.statement,
            status: f?.status,
            ...(f?.reason ? { reason: f.reason } : {}),
            primary: f?.primary === true,
            columns: Array.isArray(f?.columns) ? f.columns : [],
            rowCount: typeof f?.rowCount === 'number' ? f.rowCount : null,
            truncated: f?.truncated === true,
            ...(f?.chart ? { chart: f.chart } : {}),
            ...(shareEvidence(f?.evidence) ? { evidence: shareEvidence(f.evidence) } : {}),
          }))
        : [],
      unanswered: Array.isArray(report.unanswered) ? report.unanswered : [],
      assumptions: Array.isArray(report.assumptions) ? report.assumptions : [],
      stoppedBy: report.stoppedBy ?? null,
      writer: report.writer,
      outsideContext: report.outsideContext ?? null,
    };
  }
  return Object.keys(out).length ? out : null;
}

/**
 * The `purpose` stored on a trace row (DA5.1): the call's purpose, with the
 * streaming fallback and the number of requests appended when there was one
 * (`route [stream_fallback=not_streamed]`, `plan_generation [attempts=2]`),
 * and `tokens=estimated` when its token counts hold an estimate (DA6.2), so
 * the row says how the reply was obtained. At most 100 characters.
 */
export function tracePurposeForRow(trace: Pick<CollectedTrace, 'purpose' | 'streamFallback' | 'attempts' | 'tokensEstimated'>): string {
  const notes = [
    ...(trace.streamFallback ? [`stream_fallback=${trace.streamFallback}`] : []),
    ...(trace.attempts && trace.attempts > 1 ? [`attempts=${trace.attempts}`] : []),
    ...(trace.tokensEstimated ? ['tokens=estimated'] : []),
  ];
  const purpose = notes.length ? `${trace.purpose} [${notes.join(' ')}]` : trace.purpose;
  return purpose.slice(0, 100);
}
