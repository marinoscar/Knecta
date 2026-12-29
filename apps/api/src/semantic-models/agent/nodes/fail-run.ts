import { Logger } from '@nestjs/common';
import { AgentStateType } from '../state';
import { PrismaService } from '../../../prisma/prisma.service';
import { DESCRIBE_FAILURE_MESSAGE, describeFailure } from '../describe/describe-failure';
import { buildRunReport, mergeRunReport } from '../report/run-report';
import { readStoredReport } from './persist-model';
import { endLiveRun, isRunCancelled } from '../run-cancellation';

const logger = new Logger('FailRun');

/** Longest `errorMessage` written on a failed run. */
const MAX_ERROR_MESSAGE = 1000;

/**
 * End state for a run whose model has a fatal issue (SMQ.2), or whose tables
 * the AI model could not describe (#1370). The run becomes
 * `failed` with a short summary and its report; no model row is created, so
 * nothing becomes `ready`.
 */
export function createFailRunNode(prisma: PrismaService) {
  return async (state: AgentStateType) => {
    const notDescribed = describeFailure(state);
    const error = state.error || (notDescribed && DESCRIBE_FAILURE_MESSAGE[notDescribed]);
    const report = buildRunReport({ ...state, error }, { failed: true });
    const fatalCount = report.validation.fatal.length;
    const summary = (
      error ||
      `The generated model has ${fatalCount} fatal issue(s) and was not saved`
    ).slice(0, MAX_ERROR_MESSAGE);

    // SMQ.14: a cancelled run stays cancelled
    if (state.runId && (await isRunCancelled(prisma, state.runId))) {
      logger.warn(`Run ${state.runId} was cancelled: not marked failed`);
      return { semanticModelId: null, error: summary };
    }

    if (state.runId) {
      const stored = await readStoredReport(prisma, state.runId);
      const ended = await endLiveRun(prisma, state.runId, {
        status: 'failed',
        errorMessage: summary,
        completedAt: new Date(),
        report: mergeRunReport(stored, report) as any,
      });
      if (!ended) {
        logger.warn(`Run ${state.runId} had already ended: not marked failed`);
        return { semanticModelId: null, error: summary };
      }
    }

    logger.warn(`Run ${state.runId} failed: ${fatalCount} fatal issue(s); no model saved`);

    return {
      semanticModelId: null,
      error: summary,
    };
  };
}
