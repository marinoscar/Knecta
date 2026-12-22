import { Controller, Get, HttpException, HttpStatus, Param, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiProduces, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';

import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { InMemoryRateLimiter } from '../../oauth/rate-limiter';
import { DiagnosticsExportService, type DiagnosticsFile } from './diagnostics-export.service';
import { DIAGNOSTIC_BUNDLE_LEVELS } from './bundle.types';
import {
  CHAT_DIAGNOSTICS_FORMATS,
  ChatDiagnosticsQueryDto,
  MESSAGE_DIAGNOSTICS_FORMATS,
  MessageDiagnosticsQueryDto,
} from './dto/diagnostics-query.dto';

export const DIAGNOSTICS_RATE_LIMIT = 20;
export const DIAGNOSTICS_RATE_WINDOW_MS = 60 * 1000;

const LEVEL_NOTE =
  'level shareable (default) is redacted: SQL literals and values of the data are removed, and any text written from result rows ' +
  '(the answer among them) is replaced by a marker; level full is the stored record unchanged and is sensitive.';

/**
 * Diagnostics downloads for the owner of a chat (DIAG.3, #517; epic #514).
 * Not reachable through MCP or a share link.
 */
@ApiTags('Data Agent')
@Controller('data-agent')
export class DiagnosticsController {
  /** 20 downloads per user per minute, across both routes. */
  readonly limiter = new InMemoryRateLimiter(DIAGNOSTICS_RATE_LIMIT, DIAGNOSTICS_RATE_WINDOW_MS);

  constructor(private readonly exportService: DiagnosticsExportService) {}

  @Get('chats/:chatId/messages/:messageId/diagnostics')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_READ] })
  @ApiOperation({
    summary: 'Download the diagnostics of one answer (data_agent:read, chat owner)',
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
  @ApiProduces('application/json', 'text/markdown')
  @ApiResponse({ status: 200, description: 'The file' })
  @ApiResponse({ status: 400, description: 'Unknown format or level' })
  @ApiResponse({ status: 404, description: 'Chat or message not found, or diagnostics are switched off' })
  @ApiResponse({ status: 429, description: 'Too many downloads (TOO_MANY_REQUESTS); Retry-After says when to try again' })
  async messageDiagnostics(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Query() query: MessageDiagnosticsQueryDto,
    @CurrentUser('id') userId: string,
    @Res() res: FastifyReply,
  ) {
    await this.exportService.assertEnabled();
    this.countDownload(userId, res);
    const file = await this.exportService.exportMessage(chatId, messageId, userId, query.format, query.level);
    return this.send(res, file);
  }

  @Get('chats/:chatId/diagnostics')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_READ] })
  @ApiOperation({
    summary: 'Download the diagnostics of a whole chat (data_agent:read, chat owner)',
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
  @ApiProduces('application/json', 'application/x-ndjson', 'text/markdown')
  @ApiResponse({ status: 200, description: 'The file' })
  @ApiResponse({ status: 400, description: 'Unknown format or level' })
  @ApiResponse({ status: 404, description: 'Chat not found, or diagnostics are switched off' })
  @ApiResponse({ status: 429, description: 'Too many downloads (TOO_MANY_REQUESTS); Retry-After says when to try again' })
  async chatDiagnostics(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Query() query: ChatDiagnosticsQueryDto,
    @CurrentUser('id') userId: string,
    @Res() res: FastifyReply,
  ) {
    await this.exportService.assertEnabled();
    this.countDownload(userId, res);
    const file = await this.exportService.exportChat(chatId, userId, query.format, query.level);
    return this.send(res, file);
  }

  /** One hit of the caller's shared limit; 429 with Retry-After when over it. */
  private countDownload(userId: string, res: FastifyReply): void {
    const limit = this.limiter.hit(userId);
    if (limit.allowed) return;
    res.header('Retry-After', String(limit.retryAfterSeconds));
    throw new HttpException(
      { code: 'TOO_MANY_REQUESTS', message: 'Too many diagnostics downloads; try again later' },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private send(res: FastifyReply, file: DiagnosticsFile) {
    return res
      .status(200)
      .header('Content-Type', file.contentType)
      .header('Content-Disposition', `attachment; filename="${file.filename}"`)
      .header('Cache-Control', 'no-store')
      .send(file.body);
  }
}
