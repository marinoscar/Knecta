import { Controller, Logger, Param, Post, Res } from '@nestjs/common';
import { ApiExcludeController, ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { FastifyReply } from 'fastify';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { openSseStream } from '../common/sse/sse-stream';
import { errorKind } from '../common/utils/error-kind';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { DataImportsService } from './data-imports.service';
import { DataImportStreamEvent } from './data-imports.types';

/**
 * The live view of an import run (#823). It starts nothing and nobody needs it:
 * `GET runs/:runId` says the same. Any number of clients may attach.
 *
 * Events, each `{ type, data, timestamp }`:
 * - progress: the run as `GET runs/:runId` returns it; first, and after each change
 * - phase_start, phase_complete, table_start, table_complete, table_error: as
 *   they happen, only when this API process does the import
 * - run_complete or run_error: how the run ended; the last one
 */
@ApiExcludeController()
@Controller('data-imports')
export class DataImportsStreamController {
  private readonly logger = new Logger(DataImportsStreamController.name);

  constructor(private readonly service: DataImportsService) {}

  @Post('runs/:runId/stream')
  @Auth({ permissions: [PERMISSIONS.DATA_IMPORTS_READ] })
  @ApiOperation({ summary: 'Watch an import run via SSE' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: 'SSE stream: the run now, its events, and its end' })
  @ApiResponse({ status: 404, description: 'Run not found, or of another person\'s import' })
  async streamRun(@Param('runId', ParseUUIDPipe) runId: string, @CurrentUser() user: RequestUser, @Res() reply: FastifyReply) {
    // A 404 while the answer can still be JSON
    await this.service.getRun(runId, user);

    const left = new AbortController();
    const { emit, end } = openSseStream<DataImportStreamEvent>(reply, { named: true });
    reply.raw.on('close', () => left.abort());
    try {
      await this.service.watchRun(runId, user, emit, left.signal);
    } catch (error) {
      // Without a last event: the client goes on with GET runs/:runId, and so does the import
      this.logger.warn(`The live view of import run ${runId} broke off (${errorKind(error)})`);
    } finally {
      end();
    }
  }
}
