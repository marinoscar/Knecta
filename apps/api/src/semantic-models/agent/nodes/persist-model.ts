import { Logger } from '@nestjs/common';
import { AgentStateType } from '../state';
import { PrismaService } from '../../../prisma/prisma.service';
import { computeModelStats } from '../../utils/compute-model-stats';
import { buildRunReport, mergeRunReport, SemanticModelRunReport } from '../report/run-report';
import { buildGenerationRows, writeGenerationRows } from '../../elements/generation-elements';
import { withMetricOutcomes } from '../../elements/metric-elements';
import { BULK_TRANSACTION_OPTIONS } from '../../elements/element-batch';
import { RunCancelledError } from '../run-cancellation';
import { newModelSources } from '../../sources/source-rows';
import { plannedDescription } from '../../sources/generation-plan';
import { withReviewFindings } from '../../elements/review-elements';
import { GENERATION_CONTEXT_MAX_LENGTH, normalizeGenerationContext } from '../../context/generation-context';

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

    // The model, its spec columns (SMQ.4), one element row per dataset, field,
    // relationship and metric (SMQ.5) and the run with its report (SMQ.2) are
    // written in one transaction: either all of them are stored or none.
    // SMQ.7: relationship rows carry their proof; SMQ.8: kept metrics carry their checks, rejected ones become rejected proposals
    // SMQ.9: verify findings and repairs go to the element evidence; an open finding keeps the element needs_review
    const elementRows = withReviewFindings(
      withMetricOutcomes(
        buildGenerationRows(
          state.semanticModel,
          state.relationshipCandidates ?? [],
          state.relationshipOutcomes ?? [],
          state.tableProfiles ?? [],
        ),
        state.metricOutcomes ?? [],
      ),
      state.verifyFindings ?? [],
      state.repairs ?? null,
    );
    const report: SemanticModelRunReport | null = state.runId ? buildRunReport(state) : null;
    // SMS.1: the wizard's instructions become the model's generation context
    const generationContext = normalizeGenerationContext(state.instructions)?.slice(0, GENERATION_CONTEXT_MAX_LENGTH) ?? null;
    const stored = state.runId ? await readStoredReport(prisma, state.runId) : null;

    let persisted: { semanticModel: { id: string }; elements: { created: number } };
    try {
      persisted = await prisma.$transaction(async (tx) => {
        // SMQ.14: a run cancelled meanwhile stores nothing and stays cancelled
        let givenDescription: string | null = null;
        if (state.runId) {
          const current = await tx.semanticModelRun.findUnique({ where: { id: state.runId }, select: { status: true, plan: true } });
          if (current?.status === 'cancelled') throw new RunCancelledError(state.runId);
          givenDescription = plannedDescription(current?.plan);
        }
        const created = await tx.semanticModel.create({
          data: {
            name,
            description: givenDescription ?? description,
            connectionId: state.connectionId,
            databaseName: state.databaseName,
            // #638: one source until the agent reads several (#644)
            sources: await newModelSources(tx, [{ connectionId: state.connectionId, databaseName: state.databaseName }]),
            status: 'ready',
            model: state.semanticModel as any,
            tableCount: stats.tableCount,
            fieldCount: stats.fieldCount,
            relationshipCount: stats.relationshipCount,
            metricCount: stats.metricCount,
            createdByUserId: state.userId,
            ...(generationContext
              ? {
                  generationContext,
                  generationContextCreatedById: state.userId || null,
                  generationContextUpdatedById: state.userId || null,
                  generationContextUpdatedAt: new Date(),
                }
              : {}),
            ...(state.specValidation
              ? {
                  specVersion: state.specValidation.specVersion,
                  specValid: state.specValidation.valid,
                  specProblems: state.specValidation.problems as unknown as object,
                  specValidatedAt: new Date(state.specValidation.validatedAt),
                }
              : {}),
          },
        });
        const written = await writeGenerationRows(tx, created.id, state.runId ?? null, elementRows);

        if (state.runId && report) {
          await tx.semanticModelRun.update({
            where: { id: state.runId },
            data: {
              status: 'completed',
              semanticModelId: created.id,
              completedAt: new Date(),
              report: mergeRunReport(stored, report) as any,
            },
          });
        }
        return { semanticModel: created, elements: written };
      }, BULK_TRANSACTION_OPTIONS);
    } catch (err) {
      if (err instanceof RunCancelledError) {
        logger.warn(`Run ${state.runId} was cancelled: no model saved`);
        return { semanticModelId: null };
      }
      throw err;
    }
    const { semanticModel, elements } = persisted;
    logger.log(`Model ${semanticModel.id}: ${elements.created} element rows written`);
    if (state.runId && report) {
      logger.log(
        `Run ${state.runId} completed (${report.outcome}): ${report.datasets.generated}/${report.datasets.selected} datasets, ${report.datasets.failed.length} failed tables`,
      );
    }

    return {
      semanticModelId: semanticModel.id,
    };
  };
}
