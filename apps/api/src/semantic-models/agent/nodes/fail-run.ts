import { Logger } from '@nestjs/common';
import { AgentStateType } from '../state';
import { PrismaService } from '../../../prisma/prisma.service';
import { buildRunReport, mergeRunReport } from '../report/run-report';
import { readStoredReport } from './persist-model';

const logger = new Logger('FailRun');

/** Longest `errorMessage` written on a failed run. */
const MAX_ERROR_MESSAGE = 1000;

/**
 * End state for a run whose model has a fatal issue (SMQ.2). The run becomes
 * `failed` with a short summary and its report; no model row is created, so
 * nothing becomes `ready`.
 */
export function createFailRunNode(prisma: PrismaService) {
  return async (state: AgentStateType) => {
    const report = buildRunReport(state, { failed: true });
    const fatalCount = report.validation.fatal.length;
    const summary = (
      state.error ||
      `The generated model has ${fatalCount} fatal issue(s) and was not saved`
    ).slice(0, MAX_ERROR_MESSAGE);

    if (state.runId) {
      const stored = await readStoredReport(prisma, state.runId);
      await prisma.semanticModelRun.update({
        where: { id: state.runId },
        data: {
          status: 'failed',
          errorMessage: summary,
          completedAt: new Date(),
          report: mergeRunReport(stored, report) as any,
        },
      });
    }

    logger.warn(`Run ${state.runId} failed: ${fatalCount} fatal issue(s); no model saved`);

    return {
      semanticModelId: null,
      error: summary,
    };
  };
}
