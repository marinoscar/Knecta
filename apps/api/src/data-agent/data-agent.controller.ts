import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';

import { DataAgentService } from './data-agent.service';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { Public } from '../auth/decorators/public.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { CreateChatDto } from './dto/create-chat.dto';
import { UpdateChatDto } from './dto/update-chat.dto';
import { ChatQueryDto } from './dto/chat-query.dto';
import { SendMessageDto } from './dto/send-message.dto';
import { CreatePreferenceDto } from './dto/create-preference.dto';
import { UpdatePreferenceDto } from './dto/update-preference.dto';
import { PreferenceQueryDto } from './dto/preference-query.dto';
import { CreateShareDto } from './dto/create-share.dto';
import { StarterQuestionsService } from '../ontologies/suggestions/starter-questions.service';
import { AnswerFeedbackService } from './feedback/answer-feedback.service';
import { ApiTag } from '../openapi/api-tags';
import { ApiBareData, ApiData } from '../openapi/response-schema';
import { ChatShareSchema, DataAgentChatDetailSchema, DataAgentChatPageSchema, DataAgentChatSchema, DataAgentFeaturesSchema, DataAgentPreferenceSchema, SentMessageSchema, SharedChatSchema, StarterQuestionsSchema } from './data-agent.responses';
import { LlmTraceSchema } from '../semantic-models/semantic-models.responses';

@ApiTag('CHATS')
@Controller('data-agent')
export class DataAgentController {
  constructor(
    private readonly dataAgentService: DataAgentService,
    private readonly starterQuestionsService: StarterQuestionsService,
    @Optional() private readonly answerFeedbackService?: AnswerFeedbackService,
  ) {}

  // ─── Features (DA4.15, #348) ───

  @Get('features')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_READ] })
  @ApiOperation({
    summary: 'Get which Data Agent features are on',
    description:
      'For any user who can use the Data Agent (system settings need system_settings:read): web search ' +
      '(features.webSearchEnabled), suggestions (dataAgent.suggestions.enabled), ' +
      'the diagnostics downloads (dataAgent.diagnostics.enabled), rating an answer (dataAgent.feedback.enabled), ' +
      'question usage (dataAgent.usage.enabled and dataAgent.diagnostics.enabled both on) ' +
      'and whether you can make public links (access.publicChatLinks.enabled, and your role).',
  })
  @ApiData(DataAgentFeaturesSchema, { description: '{ webSearch: { enabled }, suggestions: { enabled }, diagnostics: { enabled }, feedback: { enabled }, usage: { enabled }, publicLinks: { enabled } }' })
  async getFeatures(@CurrentUser() user: RequestUser) {
    return this.dataAgentService.getFeatures(user);
  }

  // ─── Starter questions (DA4.22, #356) ───

  @Get('ontologies/:id/starter-questions')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_READ], access: 'in-service' })
  @ApiOperation({
    summary: 'List starter questions for a new chat',
    description:
      'At most 6 questions built in code, no model call: the question text of active verified queries (most recently validated first), ' +
      'then "{metric} by {dimension}" templates over the semantic model. Never a value of a field. ' +
      'For an ontology without a semantic model, questions about its definitions ("What is a Supplier?"). ' +
      'Empty when dataAgent.suggestions.enabled is off.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(StarterQuestionsSchema, { description: '{ ontologyId, questions: [{ text, source: verified_query | template }] }' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 409, description: 'ONTOLOGY_NOT_AVAILABLE: the ontology is switched off for the Data Agent' })
  async getStarterQuestions(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    await this.dataAgentService.assertOntologyAvailableForAgent(user, id);
    const questions = await this.starterQuestionsService.getStarterQuestions(id);
    return { ontologyId: id, questions };
  }

  // ─── Preferences endpoints ───

  @Get('preferences')
  @ApiTag('AGENT_PREFERENCES')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_READ] })
  @ApiOperation({ summary: 'List your preferences' })
  @ApiQuery({ name: 'ontologyId', required: false, type: String })
  @ApiQuery({ name: 'scope', required: false, enum: ['global', 'ontology', 'all'] })
  @ApiBareData(DataAgentPreferenceSchema.array(), { description: 'Preferences returned' })
  async getPreferences(
    @Query() query: PreferenceQueryDto,
    @CurrentUser('id') userId: string,
  ) {
    const data = await this.dataAgentService.getPreferences(userId, query.ontologyId, query.scope);
    return { data };
  }

  @Post('preferences')
  @ApiTag('AGENT_PREFERENCES')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_WRITE], access: 'in-service' })
  @ApiOperation({ summary: 'Create or update a preference' })
  @ApiData(DataAgentPreferenceSchema, { status: 201, description: 'Preference created or updated' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async createPreference(
    @Body() dto: CreatePreferenceDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.dataAgentService.savePreference(user, dto);
  }

  @Patch('preferences/:id')
  @ApiTag('AGENT_PREFERENCES')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_WRITE], access: 'in-service' })
  @ApiOperation({ summary: 'Update a preference' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(DataAgentPreferenceSchema, { description: 'Preference updated' })
  @ApiResponse({ status: 404, description: 'Preference not found, or no access to the ontology it is for' })
  async updatePreference(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePreferenceDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.dataAgentService.updatePreference(id, user, dto);
  }

  @Delete('preferences/:id')
  @ApiTag('AGENT_PREFERENCES')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_WRITE] })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a preference' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Preference deleted' })
  @ApiResponse({ status: 404, description: 'Preference not found' })
  async deletePreference(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') userId: string,
  ) {
    await this.dataAgentService.deletePreference(id, userId);
  }

  @Delete('preferences')
  @ApiTag('AGENT_PREFERENCES')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_WRITE] })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete all your preferences' })
  @ApiQuery({ name: 'ontologyId', required: false, type: String })
  @ApiResponse({ status: 204, description: 'Preferences cleared' })
  async clearPreferences(
    @Query('ontologyId') ontologyId: string | undefined,
    @CurrentUser('id') userId: string,
  ) {
    await this.dataAgentService.clearPreferences(userId, ontologyId || undefined);
  }

  // ─── Public share endpoint — MUST be before chats/:id to avoid route collision ───

  @Get('share/:shareToken')
  @ApiTag('CHAT_SHARING')
  @Public()
  @ApiOperation({ summary: 'Get a shared chat', description: 'Public: anyone with the link can read the chat.' })
  @ApiParam({ name: 'shareToken', type: String })
  @ApiData(SharedChatSchema, { description: 'Shared chat data returned' })
  @ApiResponse({ status: 404, description: 'Share not found' })
  @ApiResponse({ status: 410, description: 'The link no longer opens: revoked, expired, public links switched off, or the owner of the chat is disabled or lost access to its ontology. One message for all' })
  async getSharedChat(@Param('shareToken') shareToken: string) {
    return this.dataAgentService.getSharedChat(shareToken);
  }

  @Post('chats')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_WRITE], access: 'in-service' })
  @ApiOperation({ summary: 'Create a chat' })
  @ApiData(DataAgentChatSchema, { status: 201, description: 'Chat created' })
  @ApiResponse({ status: 400, description: 'Invalid request data' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({
    status: 409,
    description:
      'Ontology not ready, or switched off for the Data Agent (code ONTOLOGY_NOT_AVAILABLE)',
  })
  async createChat(
    @Body() dto: CreateChatDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.dataAgentService.createChat(dto, user);
  }

  @Get('chats')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_READ] })
  @ApiOperation({ summary: 'List your chats' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'ontologyId', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, enum: ['createdAt', 'updatedAt', 'name'] })
  @ApiQuery({ name: 'sortOrder', required: false, enum: ['asc', 'desc'] })
  @ApiQuery({ name: 'mode', required: false, enum: ['deep_research'], description: 'Only chats whose last answer is a Deep research run' })
  @ApiData(DataAgentChatPageSchema, { description: 'Paginated list of chats' })
  async listChats(
    @Query() query: ChatQueryDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.dataAgentService.findChats(query, userId);
  }

  @Get('chats/:chatId/messages/:messageId/traces')
  @ApiTag('DIAGNOSTICS')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_READ] })
  @ApiOperation({ summary: 'List the LLM traces of an answer' })
  @ApiParam({ name: 'chatId', type: String, format: 'uuid' })
  @ApiParam({ name: 'messageId', type: String, format: 'uuid' })
  @ApiBareData(LlmTraceSchema.array(), { description: 'LLM traces returned' })
  @ApiResponse({ status: 404, description: 'Chat or message not found' })
  async getMessageTraces(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @CurrentUser('id') userId: string,
  ) {
    const traces = await this.dataAgentService.getMessageTraces(messageId, chatId, userId);
    return { data: traces };
  }

  @Get('chats/:id')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_READ], access: 'in-service' })
  @ApiOperation({ summary: 'Get a chat with its messages' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(DataAgentChatDetailSchema, { description: 'Chat found. Each assistant message carries `feedback`: your own rating ({ rating, reason, comment, reviewRequested, reviewStatus, updatedAt }) or null (DA4.18; absent on benchmark trial chats).' })
  @ApiResponse({ status: 404, description: 'Chat not found' })
  async getChat(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    const chat = await this.dataAgentService.getOwnChat(id, user);
    if (!this.answerFeedbackService || chat.benchmarkId || !Array.isArray(chat.messages)) return chat;
    const answers = chat.messages.filter((m) => m.role === 'assistant').map((m) => m.id);
    const feedback = await this.answerFeedbackService.forMessages(user.id, answers);
    return {
      ...chat,
      messages: chat.messages.map((m) =>
        m.role === 'assistant' ? { ...m, feedback: feedback.get(m.id) ?? null } : m,
      ),
    };
  }

  @Patch('chats/:id')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_WRITE] })
  @ApiOperation({ summary: 'Rename a chat' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(DataAgentChatSchema, { description: 'Chat updated' })
  @ApiResponse({ status: 404, description: 'Chat not found' })
  async updateChat(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateChatDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.dataAgentService.updateChat(id, dto, userId);
  }

  @Delete('chats/:id')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DELETE] })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a chat' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Chat deleted' })
  @ApiResponse({ status: 404, description: 'Chat not found' })
  async deleteChat(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') userId: string,
  ) {
    await this.dataAgentService.deleteChat(id, userId);
  }

  @Post('chats/:id/messages')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_WRITE], access: 'in-service' })
  @ApiOperation({ summary: 'Send a message', description: 'Stores your message and a pending answer. The stream route then runs the Data Agent.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(SentMessageSchema, { status: 201, description: 'Message sent, assistant response pending' })
  @ApiResponse({ status: 403, description: 'ONTOLOGY_ACCESS_REMOVED: you no longer have access to the ontology of the chat' })
  @ApiResponse({ status: 404, description: 'Chat not found' })
  @ApiResponse({
    status: 409,
    description: "The chat's ontology is switched off for the Data Agent (code ONTOLOGY_NOT_AVAILABLE)",
  })
  async sendMessage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SendMessageDto,
    @CurrentUser() user: RequestUser,
  ) {
    // DA4.15: Standard keeps today's call; deep_research is stored on the pending message
    if (dto.mode === 'deep_research') {
      return this.dataAgentService.createMessagePair(id, dto.content, user, { mode: 'deep_research' });
    }
    return this.dataAgentService.createMessagePair(id, dto.content, user);
  }

  // ─── Share management endpoints (owner-only) ───

  @Post('chats/:id/share')
  @ApiTag('CHAT_SHARING')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_SHARE], access: 'in-service' })
  @ApiOperation({ summary: 'Create a share link', description: 'Anyone with the link can read the chat, while you have access to its ontology and public links are on.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ChatShareSchema, { status: 201, description: 'Share link created' })
  @ApiResponse({ status: 403, description: 'PUBLIC_LINKS_DISABLED: an administrator switched public links off. ONTOLOGY_ACCESS_REMOVED: you no longer have access to the ontology of the chat' })
  @ApiResponse({ status: 404, description: 'Chat not found' })
  async createShare(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateShareDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.dataAgentService.createShare(id, user, dto.expiresInDays);
  }

  @Get('chats/:id/share')
  @ApiTag('CHAT_SHARING')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_READ] })
  @ApiOperation({ summary: 'Get the share link of a chat' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ChatShareSchema, { description: 'Share status returned' })
  @ApiResponse({ status: 404, description: 'Chat or share not found' })
  async getShareStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') userId: string,
  ) {
    const share = await this.dataAgentService.getShareStatus(id, userId);
    if (!share) throw new NotFoundException('No active share found');
    return share;
  }

  @Delete('chats/:id/share')
  @ApiTag('CHAT_SHARING')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_WRITE] })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke the share link of a chat' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Share revoked' })
  @ApiResponse({ status: 404, description: 'Chat or share not found' })
  async revokeShare(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') userId: string,
  ) {
    await this.dataAgentService.revokeShare(id, userId);
  }
}
