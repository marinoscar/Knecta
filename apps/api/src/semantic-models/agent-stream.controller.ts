import { Controller, Param, Post, Res } from '@nestjs/common';
import { ApiExcludeEndpoint } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { openSseStream } from '../common/sse/sse-stream';
import { isRunOver, runEndEvent } from './runs/run-events';
import { SemanticRunJobs } from './runs/semantic-run-jobs.service';
import { SemanticModelsService } from './semantic-models.service';

/** How often a stream reads the run: the only news of one that another API process runs. */
export const RUN_VIEW_POLL_MS = 2000;

/**
 * Follows a generation run (#821). It starts nothing: the run works with any
 * number of readers, and with none.
 */
@Controller('semantic-models')
export class AgentStreamController {
  constructor(
    private readonly semanticModels: SemanticModelsService,
    private readonly runs: SemanticRunJobs,
  ) {}

  /**
   * SSE: `run_start`; a `run_progress` with the progress of the run now, and
   * again whenever it changes; the events of its nodes while this process runs
   * it; and one last event (`run_complete`, `run_error` or `run_cancelled`).
   */
  @Post('runs/:runId/stream')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE], access: 'in-service' })
  @ApiExcludeEndpoint()
  async streamAgentRun(@Param('runId', ParseUUIDPipe) runId: string, @CurrentUser() user: RequestUser, @Res() res: FastifyReply): Promise<void> {
    // 404 while the answer can still have a status
    await this.semanticModels.assertRunAccess(runId, user, 'edit');

    const { emit, end } = openSseStream(res);
    let left = false;
    /** The run ended, or the reader left: do not wait for the next read. */
    let news = false;
    let wake = () => {};
    const tellNews = () => {
      news = true;
      wake();
    };
    res.raw.on?.('close', () => {
      left = true;
      tellNews();
    });
    const unfollow = this.runs.follow(runId, { event: emit, ended: tellNews });
    try {
      emit({ type: 'run_start' });
      let shown = '';
      while (!left) {
        news = false;
        // Held first: a run that this process let go of afterwards is read again
        const held = this.runs.isHeld(runId);
        const run = await this.read(runId, user).catch((error) => {
          // Deleted, or the access was taken away, meanwhile. A database that does not answer is asked again
          if (error?.status === 404 || error?.status === 403) left = true;
          return null;
        });
        if (run) {
          const { updatedAt, ...progress } = run.progress;
          if (JSON.stringify(progress) !== shown) emit({ type: 'run_progress', status: run.status, progress: run.progress });
          shown = JSON.stringify(progress);
          // The last node ends the row, and this process then writes the last steps and tokens
          if (isRunOver(run.status) && !held) {
            emit(runEndEvent(run));
            return;
          }
        }
        if (news || left) continue;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, RUN_VIEW_POLL_MS);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
    } finally {
      unfollow();
      end();
    }
  }

  /** The run now, for a reader who may still see it. */
  private async read(runId: string, user: RequestUser) {
    await this.semanticModels.assertRunAccess(runId, user, 'edit');
    return this.semanticModels.getRun(runId, user);
  }
}
