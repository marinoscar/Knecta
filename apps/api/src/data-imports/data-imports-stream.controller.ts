import {
  Controller,
  Post,
  Param,
  ParseUUIDPipe,
  Res,
  Logger,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { ApiExcludeController, ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { FastifyReply } from 'fastify';
import { Auth } from '../auth/decorators/auth.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { openSseStream } from '../common/sse/sse-stream';
import { DataImportsService } from './data-imports.service';
import { DataImportStreamEvent, ImportRunError } from './data-imports.types';

/**
 * Data Imports Stream Controller
 *
 * Provides SSE streaming of import execution progress.
 *
 * Event types emitted:
 * - run_start: Import execution started
 * - phase_start: Phase started (parsing, converting, uploading, connecting)
 * - phase_complete: Phase completed
 * - table_start: Per-table conversion started
 * - table_complete: Per-table conversion completed
 * - table_error: Per-table error (import continues with remaining tables)
 * - progress: General progress update
 * - run_complete: Import completed (status: ready | partial)
 * - run_error: Import failed
 */
@ApiExcludeController()
@Controller('data-imports')
export class DataImportsStreamController {
  private readonly logger = new Logger(DataImportsStreamController.name);

  constructor(private readonly service: DataImportsService) {}

  @Post('runs/:runId/stream')
  @Auth({ permissions: [PERMISSIONS.DATA_IMPORTS_WRITE] })
  @ApiOperation({ summary: 'Stream import execution progress via SSE' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: 'SSE stream of import events' })
  @ApiResponse({ status: 400, description: 'Run is in a terminal state' })
  @ApiResponse({ status: 404, description: 'Run not found' })
  @ApiResponse({ status: 409, description: 'IMPORT_RUN_ALREADY_EXECUTING: follow it with GET runs/:runId' })
  async streamRun(
    @Param('runId', ParseUUIDPipe) runId: string,
    @Res() reply: FastifyReply,
  ) {
    // 1. Verify run exists and is in a valid state.
    //    getRun() throws NotFoundException if the run does not exist — the
    //    exception propagates normally before we hijack the response.
    const run = await this.service.getRun(runId);

    const terminalStatuses = ['completed', 'failed', 'cancelled'];
    if (terminalStatuses.includes(run.status)) {
      throw new BadRequestException(
        `Run ${runId} is in terminal state '${run.status}' and cannot be streamed`,
      );
    }

    // 2. Atomic claim — transitions pending → parsing.
    //    Returns false if another process already claimed it.
    const claimed = await this.service.claimRun(runId);
    if (!claimed) {
      throw new ConflictException({
        code: 'IMPORT_RUN_ALREADY_EXECUTING',
        message: 'This import is already running. Its progress is on the run.',
      });
    }

    // 3. The SSE stream; its frames are named after the event type.
    const { emit: sendEvent, end } = openSseStream<DataImportStreamEvent>(reply, { named: true });

    // 4. A client that leaves stops the writing, never the import (#818).
    reply.raw.on('close', () => {
      if (!reply.raw.writableEnded) this.logger.log(`Client disconnected from stream for run ${runId}; the import goes on`);
    });

    try {
      this.logger.log(`Starting SSE stream for import run ${runId}`);

      // 5. Execute the import pipeline.
      //    executeImport() emits run_start, phase_*, table_*, run_complete /
      //    run_error events via onEvent and also updates run status in the DB.
      await this.service.executeImport(runId, sendEvent);

      this.logger.log(`Import run ${runId} is over`);
    } catch (error) {
      // Unexpected error outside of normal import error handling
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      this.logger.error(
        `SSE stream error for run ${runId}: ${errorMessage}`,
        error instanceof Error ? error.stack : undefined,
      );

      sendEvent({
        type: 'run_error',
        data: { code: 'import_failed', message: 'The import stopped because of an unexpected error. Try again.' } satisfies ImportRunError,
        timestamp: new Date().toISOString(),
      });
    } finally {
      end();
    }
  }
}
