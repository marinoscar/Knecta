import {
  Controller,
  Post,
  Param,
  Res,
  Logger,
  HttpCode,
  ParseUUIDPipe,
  NotFoundException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiParam, ApiExcludeEndpoint } from '@nestjs/swagger';
import { FastifyReply } from 'fastify';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { DataAgentService } from './data-agent.service';
import { DataAgentAgentService } from './agent/agent.service';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { LlmModelConfig } from '../llm/llm.service';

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
 *   sent as soon as the query returns
 * - tool_start: Tool execution started (with tool name and arguments)
 * - tool_end: Tool execution completed (with result)
 * - tool_error: Tool execution failed (with error message)
 * - message_complete: Agent execution completed (with full content and metadata)
 * - message_error: Agent execution failed (with error message)
 */
@ApiTags('Data Agent')
@Controller('data-agent')
export class AgentStreamController {
  private readonly logger = new Logger(AgentStreamController.name);

  constructor(
    private readonly dataAgentService: DataAgentService,
    private readonly agentService: DataAgentAgentService,
    private readonly systemSettingsService: SystemSettingsService,
  ) {}

  @Post('chats/:chatId/messages/:messageId/stream')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_WRITE] })
  @HttpCode(200)
  @ApiOperation({ summary: 'Stream agent response for a message' })
  @ApiParam({ name: 'chatId', type: String, format: 'uuid' })
  @ApiParam({ name: 'messageId', type: String, format: 'uuid' })
  @ApiExcludeEndpoint()
  async streamResponse(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @CurrentUser('id') userId: string,
    @Res() res: FastifyReply,
  ) {
    // Verify chat ownership before the stream opens. An unknown chat is still
    // reported as an SSE error below (unchanged behaviour).
    const chat = await this.dataAgentService
      .findChatById(chatId, userId)
      .catch((error: unknown) => {
        if (error instanceof NotFoundException) return null;
        throw error;
      });

    // Availability guard: a switched-off ontology is refused with a plain
    // 409 ONTOLOGY_NOT_AVAILABLE response, before any SSE header is sent.
    if (chat) {
      await this.dataAgentService.assertOntologyAvailableForAgent(chat.ontologyId);
    }

    // CRITICAL: Hijack the response to prevent Fastify from closing it
    res.hijack();
    const raw = res.raw;

    // Set SSE headers
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no', // Prevent Nginx buffering
    });

    // Helper to emit SSE events
    const emit = (event: object) => {
      if (!raw.writableEnded) {
        raw.write(`data: ${JSON.stringify(event)}\n\n`);
      }
    };

    // Keep-alive heartbeat
    const keepAlive = setInterval(() => {
      if (!raw.writableEnded) {
        raw.write(': keep-alive\n\n');
      }
    }, 30_000);

    try {
      if (!chat) {
        emit({ type: 'message_error', message: 'Chat not found' });
        raw.end();
        clearInterval(keepAlive);
        return;
      }

      // Claim the message (atomic lock)
      const claimed = await this.dataAgentService.claimMessage(messageId);
      if (!claimed) {
        emit({ type: 'message_error', message: 'Message is already being processed' });
        raw.end();
        clearInterval(keepAlive);
        return;
      }

      // Get the user's question — the last user message in this chat
      const userMessage = await this.dataAgentService.getLastUserMessage(chatId);

      if (!userMessage) {
        emit({ type: 'message_error', message: 'No user message found' });
        raw.end();
        clearInterval(keepAlive);
        return;
      }

      // Resolve the provider: chat-level > system default
      const chatProvider = chat.llmProvider || null;

      // Always fetch system settings — needed for provider config and web search flag
      const systemSettings = await this.systemSettingsService.getSettings();
      const providerKey = chatProvider as 'openai' | 'anthropic' | 'azure';
      const providerConfig: LlmModelConfig | undefined = chatProvider
        ? (systemSettings.agentConfigs?.dataAgent?.[providerKey] || undefined)
        : undefined;

      // Resolve web search enablement: global flag must be ON, then chat can opt out
      const globalWebSearch = systemSettings.features?.['webSearchEnabled'] ?? false;
      const chatWebSearch = (chat as any).webSearchEnabled as boolean | null;
      const webSearchEnabled = globalWebSearch && (chatWebSearch !== false);

      // Execute the agent with streaming
      await this.agentService.executeAgent(
        chatId,
        messageId,
        userMessage.content,
        userId,
        emit,
        chatProvider || undefined,
        providerConfig,
        webSearchEnabled,
      );

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'An error occurred';
      const errorStack = error instanceof Error ? error.stack : undefined;
      this.logger.error(`Stream error: ${errorMessage}`, errorStack);
      emit({ type: 'message_error', message: errorMessage });
    } finally {
      clearInterval(keepAlive);
      if (!raw.writableEnded) {
        raw.end();
      }
    }
  }
}
