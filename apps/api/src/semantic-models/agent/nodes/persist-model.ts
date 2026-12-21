import { Logger } from '@nestjs/common';
import { AgentStateType } from '../state';
import { PrismaService } from '../../../prisma/prisma.service';
import { computeModelStats } from '../../utils/compute-model-stats';
import { buildRunReport, mergeRunReport, SemanticModelRunReport } from '../report/run-report';
import { buildGenerationRows, writeGenerationRows } from '../../elements/generation-elements';

const logger = new Logger('PersistModel');

/**
 * Store the run report on the run row, keeping fields of a stored report that
 * this version does not know (later issues add fields).
 */
export async function readStoredReport(prisma: PrismaService, runId: string): Promise<unknown> {
  const existing = await prisma.semanticModelRun.findUnique({ where: { id: runId }, select: { report: true } });
  return existing?.report ?? null;
}

export function createPersistNode(prisma: PrismaService) {
  return async (state: AgentStateType) => {
    if (!state.semanticModel) {
      return {
        error: 'No semantic model was generated',
      };
    }

    const modelDef = (state.semanticModel as any)?.semantic_model?.[0];
    const name = state.modelName || modelDef?.name || `Model for ${state.databaseName}`;
    const description = modelDef?.description || '';
    const stats = computeModelStats(state.semanticModel as Record<string, unknown>);

    // Create the semantic model and one element row per dataset, field,
    // relationship and metric (SMQ.5), together
    const elementRows = buildGenerationRows(state.semanticModel, state.relationshipCandidates ?? []);
    const { semanticModel, elements } = await prisma.$transaction(async (tx) => {
      const created = await tx.semanticModel.create({
        data: {
          name,
          description,
          connectionId: state.connectionId,
          databaseName: state.databaseName,
          status: 'ready',
          model: state.semanticModel as any,
          tableCount: stats.tableCount,
          fieldCount: stats.fieldCount,
          relationshipCount: stats.relationshipCount,
          metricCount: stats.metricCount,
          createdByUserId: state.userId,
        },
      });
      const written = await writeGenerationRows(tx, created.id, state.runId ?? null, elementRows);
      return { semanticModel: created, elements: written };
    });
    logger.log(`Model ${semanticModel.id}: ${elements.created} element rows written`);

    // Update the run, with its report (SMQ.2)
    if (state.runId) {
      const report: SemanticModelRunReport = buildRunReport(state);
      const stored = await readStoredReport(prisma, state.runId);
      await prisma.semanticModelRun.update({
        where: { id: state.runId },
        data: {
          status: 'completed',
          semanticModelId: semanticModel.id,
          completedAt: new Date(),
          report: mergeRunReport(stored, report) as any,
        },
      });
      logger.log(
        `Run ${state.runId} completed (${report.outcome}): ${report.datasets.generated}/${report.datasets.selected} datasets, ${report.datasets.failed.length} failed tables`,
      );
    }

    return {
      semanticModelId: semanticModel.id,
    };
  };
}
