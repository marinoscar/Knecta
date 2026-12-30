import {
  Controller,
  Post,
  Param,
  Res,
  Logger,
  HttpCode,
  HttpStatus,
  ConflictException,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiExcludeEndpoint, ApiResponse } from '@nestjs/swagger';
import { FastifyReply } from 'fastify';
import { assertAiBudget } from '../ai-usage/ai-usage-context';
import { TokenBudgetExceededException } from '../ai-usage/token-budget.exception';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { openSseStream } from '../common/sse/sse-stream';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { countAnswerResponse } from './answer-responses';
import { CHAT_DELETED, ChatDeletedError } from './chat-deleted';
import { NoUserMessageError, SETUP_FAILURE_MESSAGE } from './answer-end';
import { ProviderNotAvailableException } from '../llm/provider-ref';
import { DataAgentService } from './data-agent.service';
import { withoutModelId } from './diagnostics/without-model-id';
import { OntologyAccessRemovedException } from './ontology-availability';
import { LiveAnswersService } from './live-answers.service';
import { DataAgentAgentService } from './agent/agent.service';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { AnswerNowResultSchema, StopAnswerResultSchema } from './data-agent.responses';
import { traceErrorText } from '../llm/credential-redaction';

/**
 * Agent Stream Controller
 *
 * Provides SSE streaming for data agent message responses.
 *
 * Event types:
 * - message_start: Agent execution started
 * - message_chunk: A text delta of the answer as the Explainer writes it
 *   (the full answer still follows as `text` and in `message_complete`)
 * - step_result: Columns, first rows (max 50) and row count of a SQL step,
 *   sent as soon as the query returns, with the columns' number formats
 * - tool_start: Tool execution started (with tool name and arguments)
 * - tool_end: Tool execution completed (with result)
 * - tool_error: Tool execution failed (with error message)
 * - message_complete: Agent execution completed (with full content and metadata);
 *   status `cancelled` when the owner stopped it (#817), with what was written
 * - message_error: Agent execution failed (with error message); code
 *   `chat_deleted` when the chat was deleted while its answer ran
 *
 * Deep research (DA4.15, #348) adds `research_brief`, `sub_question_start`,
 * `sub_question_complete`, `research_stopped`, `finding` and `report`, and
 * `subQuestionId` on the events of a sub-run (docs/specs/DATA_AGENT_RESEARCH.md
 * section 5). The mode is read from the pending assistant message.
 */
@ApiTag('CHATS')
@Controller('data-agent')
export class AgentStreamController {
  private readonly logger = new Logger(AgentStreamController.name);

  constructor(
    private readonly dataAgentService: DataAgentService,
    private readonly agentService: DataAgentAgentService,
    private readonly systemSettingsService: SystemSettingsService,
    private readonly liveAnswers: LiveAnswersService,
  ) {}

  @Post('chats/:chatId/messages/:messageId/stream')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_WRITE], access: 'in-service' })
  @HttpCode(200)
  @ApiOperation({ summary: 'Stream agent response for a message' })
  @ApiParam({ name: 'chatId', type: String, format: 'uuid' })
  @ApiParam({ name: 'messageId', type: String, format: 'uuid' })
  @ApiExcludeEndpoint()
  async streamResponse(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @CurrentUser() user: RequestUser,
    @Res() res: FastifyReply,
  ) {
    const { id: userId } = user;
    // Chat ownership: 404 for a chat of another user, before the stream opens
    const chat = await this.dataAgentService.findChatById(chatId, userId);

    // A stopping process waits until this response is sent (#1405)
    countAnswerResponse(res.raw);

    // Access and availability, with a plain 403 ONTOLOGY_ACCESS_REMOVED or
    // 409 ONTOLOGY_NOT_AVAILABLE response, before any SSE header is sent.
    // The message ends too, unless another request is already answering it.
    try {
      await this.dataAgentService.assertOntologyAvailableForAgent(user, chat.ontologyId, { ownChat: true });
    } catch (error) {
      if (await this.dataAgentService.claimMessage(messageId, chatId)) {
        await this.dataAgentService.failAnswer(messageId, error instanceof OntologyAccessRemovedException ? 'ontology_access_removed' : 'setup_failed');
      }
      throw error;
    }

    // Claim the message (atomic lock). From here on, whatever ends this request also ends the message
    if (!(await this.dataAgentService.claimMessage(messageId, chatId))) {
      throw new ConflictException({
        code: 'ANSWER_IN_PROGRESS',
        message: 'This answer is already being written, or has ended. Read the chat to see it.',
      });
    }

    // The daily token cap (#991), once: an answer that has started always finishes.
    // Also before any SSE header: a plain 429 TOKEN_BUDGET_EXCEEDED with Retry-After.
    try {
      await assertAiBudget({ userId, feature: 'data_agent' });
    } catch (error) {
      await this.dataAgentService.failAnswer(messageId, error instanceof TokenBudgetExceededException ? 'budget_exceeded' : 'setup_failed');
      throw error;
    }

    const { emit: send, end } = openSseStream(res);
    const emit: typeof send = (event) => send('metadata' in event ? { ...event, metadata: withoutModelId(event.metadata) } : event);

    try {
      // Get the user's question — the last user message in this chat
      const userMessage = await this.dataAgentService.getLastUserMessage(chatId);
      if (!userMessage) throw new NoUserMessageError();

      // Always fetch system settings — needed for the model's settings and the web search flag
      const systemSettings = await this.systemSettingsService.getSettings();
      // The model stored with the message, checked again now (#1393); nothing of this request names one
      const choice = await this.dataAgentService.modelForAnswer(user, messageId);
      const model = await this.agentService.resolveAnswerModel(choice, systemSettings.agentConfigs?.dataAgent);

      // Resolve web search enablement: global flag must be ON, then chat can opt out
      const globalWebSearch = systemSettings.features?.['webSearchEnabled'] ?? false;
      const chatWebSearch = (chat as any).webSearchEnabled as boolean | null;
      const webSearchEnabled = globalWebSearch && (chatWebSearch !== false);

      // The mode stored on the pending message (DA4.15); Standard keeps today's call
      const mode = await this.dataAgentService.getMessageMode(chatId, messageId);

      // Execute the agent with streaming
      if (mode === 'deep_research') {
        await this.agentService.executeAgent(
          chatId,
          messageId,
          userMessage.content,
          userId,
          emit,
          model,
          webSearchEnabled,
          { mode },
        );
      } else {
        await this.agentService.executeAgent(
          chatId,
          messageId,
          userMessage.content,
          userId,
          emit,
          model,
          webSearchEnabled,
        );
      }

    } catch (error) {
      // The agent reports this itself, except when it meets it while storing another failure
      if (error instanceof ChatDeletedError) {
        this.logger.log(`Answer ${messageId} of chat ${chatId} ended: the chat was deleted`);
        emit({ type: 'message_error', message: error.message, code: CHAT_DELETED });
        return;
      }
      // No exit leaves the message `generating` (#817); one that has ended already is left as it is
      const notAvailable = error instanceof ProviderNotAvailableException;
      await this.dataAgentService.failAnswer(
        messageId,
        notAvailable ? 'provider_not_available' : error instanceof NoUserMessageError ? 'no_user_message' : 'setup_failed',
      );
      if (notAvailable) {
        this.logger.warn(`Answer ${messageId} not started: PROVIDER_NOT_AVAILABLE`);
        emit({ type: 'message_error', message: SETUP_FAILURE_MESSAGE.provider_not_available, code: 'provider_not_available' });
        return;
      }
      const errorMessage = error instanceof Error ? traceErrorText(error) : 'An error occurred';
      const errorStack = error instanceof Error && error.stack ? traceErrorText(error.stack) : undefined;
      this.logger.error(`Stream error: ${errorMessage}`, errorStack);
      emit({ type: 'message_error', message: errorMessage });
    } finally {
      end();
    }
  }

  /**
   * Stops an answer (#817): Standard or Deep research, on whichever API
   * process writes it. The message ends `cancelled` and keeps what was written.
   */
  @Post('chats/:chatId/messages/:messageId/stop')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_WRITE] })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Stop an answer that is being written',
    description:
      'Chat owner only. Works for Standard and Deep research, on any API instance: the message ends with status ' +
      '`cancelled` within a few seconds and keeps the text written so far. To get a report of what a Deep research ' +
      'answer found, use answer-now instead.',
  })
  @ApiParam({ name: 'chatId', type: String, format: 'uuid' })
  @ApiParam({ name: 'messageId', type: String, format: 'uuid' })
  @ApiData(StopAnswerResultSchema, { status: 202, description: '{ status: "stopping" }' })
  @ApiResponse({ status: 404, description: 'Chat not found' })
  @ApiResponse({ status: 409, description: 'ANSWER_NOT_RUNNING: the answer has ended, or is not an answer of this chat' })
  async stopAnswer(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @CurrentUser('id') userId: string,
  ) {
    // Chat ownership: 404 for a chat of another user
    await this.dataAgentService.findChatById(chatId, userId);
    if (!(await this.liveAnswers.requestStop(messageId, chatId))) {
      throw new ConflictException({ code: 'ANSWER_NOT_RUNNING', message: 'This answer is not being written' });
    }
    await this.dataAgentService.auditAnswerStopped(userId, chatId, messageId);
    return { status: 'stopping' as const };
  }

  /**
   * "Answer now" (DA4.15, #348; DATA_AGENT_RESEARCH.md section 5): the loop of
   * a running Deep research run stops and the report is written from what
   * exists (`research_stopped` with cap `user` on the stream). The request is
   * stored on the message (#1422), so it works on any API instance; the process
   * that writes the answer notices it within about 2 seconds. 409 when this
   * message is not running a research run (a Standard message or a finished run).
   */
  @Post('chats/:chatId/messages/:messageId/answer-now')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_WRITE] })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Stop a Deep research answer and write its report now',
    description:
      'Chat owner only. Works on any API instance: the process that writes the answer notices the request within ' +
      'about 2 seconds. The report still arrives on the stream of the message.',
  })
  @ApiParam({ name: 'chatId', type: String, format: 'uuid' })
  @ApiParam({ name: 'messageId', type: String, format: 'uuid' })
  @ApiData(AnswerNowResultSchema, { status: 202, description: '{ messageId, status: "stopping" }' })
  @ApiResponse({ status: 404, description: 'Chat not found' })
  @ApiResponse({ status: 409, description: 'RESEARCH_NOT_RUNNING: the message is not running a Deep research run' })
  async answerNow(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @CurrentUser('id') userId: string,
  ) {
    // Chat ownership: 404 for a chat of another user
    await this.dataAgentService.findChatById(chatId, userId);
    const outcome = await this.liveAnswers.requestAnswerNow(messageId, chatId);
    await this.dataAgentService.auditAnswerNow(userId, chatId, messageId, outcome);
    if (outcome === 'not_running') {
      throw new ConflictException({
        code: 'RESEARCH_NOT_RUNNING',
        message: 'This message is not running a Deep research run',
      });
    }
    return { messageId, status: 'stopping' as const };
  }
}
