import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';

import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { RateLimiter } from '../../oauth/rate-limiter';
import { DiagnosticsExportService } from './diagnostics-export.service';
import { countDiagnosticsDownload, DIAGNOSTICS_LEVEL_NOTE as LEVEL_NOTE, sendDiagnosticsFile } from './diagnostics-http';
import { DIAGNOSTIC_BUNDLE_LEVELS } from './bundle.types';
import {
  CHAT_DIAGNOSTICS_FORMATS,
  ChatDiagnosticsQueryDto,
  MESSAGE_DIAGNOSTICS_FORMATS,
  MessageDiagnosticsQueryDto,
} from './dto/diagnostics-query.dto';
import { ApiTag } from '../../openapi/api-tags';
import { DiagnosticBundleComponent } from './diagnostics.responses';
import { ApiDownload } from '../../openapi/response-schema';

export const DIAGNOSTICS_RATE_LIMIT = 20;
export const DIAGNOSTICS_RATE_WINDOW_MS = 60 * 1000;

/**
 * Diagnostics downloads for the owner of a chat (DIAG.3, #517; epic #514).
 * Not reachable through MCP or a share link.
 */
@ApiTag('DIAGNOSTICS')
@Controller('data-agent')
export class DiagnosticsController {
  /** 20 downloads per user per minute, across both routes. */
  readonly limiter = new RateLimiter('diagnostics.own', DIAGNOSTICS_RATE_LIMIT, DIAGNOSTICS_RATE_WINDOW_MS);

  constructor(private readonly exportService: DiagnosticsExportService) {}

  @Get('chats/:chatId/messages/:messageId/diagnostics')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_READ], access: 'in-service' })
  @ApiOperation({
    summary: 'Download the diagnostics of one of your answers',
    description:
      'The diagnostic bundle of one assistant message: what the run used and what happened. ' +
      `format json (default) or md. ${LEVEL_NOTE} ` +
      'Sent as an attachment, not in the { data } envelope; the file name holds ids only. ' +
      '404 for a chat that is not the caller\'s, a benchmark trial chat, a message that is not an assistant message of the chat, ' +
      'and while dataAgent.diagnostics.enabled is off. 20 downloads per user per minute across both diagnostics routes. ' +
      'Audited as data_agent.diagnostics_exported (ids, level, format and count only).',
  })
  @ApiParam({ name: 'chatId', type: String, format: 'uuid' })
  @ApiParam({ name: 'messageId', type: String, format: 'uuid' })
  @ApiQuery({ name: 'format', required: false, enum: MESSAGE_DIAGNOSTICS_FORMATS })
  @ApiQuery({ name: 'level', required: false, enum: DIAGNOSTIC_BUNDLE_LEVELS })
  @ApiDownload({ 'application/json': DiagnosticBundleComponent, 'text/markdown': null }, { description: 'The file' })
  @ApiResponse({ status: 400, description: 'Unknown format or level' })
  @ApiResponse({ status: 404, description: 'Chat or message not found, or diagnostics are switched off' })
  @ApiResponse({ status: 429, description: 'Too many downloads (TOO_MANY_REQUESTS); Retry-After says when to try again' })
  async messageDiagnostics(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Query() query: MessageDiagnosticsQueryDto,
    @CurrentUser() user: RequestUser,
    @Res() res: FastifyReply,
  ) {
    await this.exportService.assertEnabled();
    await countDiagnosticsDownload(this.limiter, user.id, res);
    const file = await this.exportService.exportMessage(chatId, messageId, user, query.format, query.level);
    return sendDiagnosticsFile(res, file);
  }

  @Get('chats/:chatId/diagnostics')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_READ], access: 'in-service' })
  @ApiOperation({
    summary: 'Download the diagnostics of one of your chats',
    description:
      'The diagnostic bundle of every finished assistant message of the chat, oldest first. ' +
      'format json (default; an array), jsonl (one bundle per line, application/x-ndjson) or md (the bundles separated by a rule). ' +
      `${LEVEL_NOTE} Sent as an attachment, not in the { data } envelope; the file name holds ids only. ` +
      '404 for a chat that is not the caller\'s, a benchmark trial chat, and while dataAgent.diagnostics.enabled is off. ' +
      '20 downloads per user per minute across both diagnostics routes. ' +
      'Audited as data_agent.diagnostics_exported (ids, level, format and count only).',
  })
  @ApiParam({ name: 'chatId', type: String, format: 'uuid' })
  @ApiQuery({ name: 'format', required: false, enum: CHAT_DIAGNOSTICS_FORMATS })
  @ApiQuery({ name: 'level', required: false, enum: DIAGNOSTIC_BUNDLE_LEVELS })
  @ApiDownload({ 'application/json': DiagnosticBundleComponent.array(), 'application/x-ndjson': null, 'text/markdown': null }, { description: 'The file' })
  @ApiResponse({ status: 400, description: 'Unknown format or level' })
  @ApiResponse({ status: 404, description: 'Chat not found, or diagnostics are switched off' })
  @ApiResponse({ status: 429, description: 'Too many downloads (TOO_MANY_REQUESTS); Retry-After says when to try again' })
  async chatDiagnostics(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Query() query: ChatDiagnosticsQueryDto,
    @CurrentUser() user: RequestUser,
    @Res() res: FastifyReply,
  ) {
    await this.exportService.assertEnabled();
    await countDiagnosticsDownload(this.limiter, user.id, res);
    const file = await this.exportService.exportChat(chatId, user, query.format, query.level);
    return sendDiagnosticsFile(res, file);
  }
}
