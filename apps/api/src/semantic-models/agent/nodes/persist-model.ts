import { Logger } from '@nestjs/common';
import { AgentStateType } from '../state';
import { recordModelCreated } from '../../../change-history/model-history';
import { PrismaService } from '../../../prisma/prisma.service';
import { computeModelStats } from '../../utils/compute-model-stats';
import { buildRunReport, mergeRunReport, SemanticModelRunReport } from '../report/run-report';
import { buildGenerationRows, writeGenerationRows } from '../../elements/generation-elements';
import { withProvenance } from '../../elements/provenance';
import { withMetricOutcomes } from '../../elements/metric-elements';
import { BULK_TRANSACTION_OPTIONS } from '../../elements/element-batch';
import { endLiveRun, RunEndedError } from '../run-cancellation';
import { modelSourcesOf } from '../../sources/source-rows';
import { fallbackModelName } from '../../sources/run-sources';
import { plannedDescription } from '../../sources/generation-plan';
import { withReviewFindings } from '../../elements/review-elements';
import { toKindColumns } from '../../context/context-part-kind';
import { joinContextParts, textAsParts, type ContextPartContent } from '../../context/context-parts';
import { RUN_CONTEXT_SELECT, RunContextService } from '../../context/run-context.service';
import type { EvidenceStore } from '../../evidence/evidence-store';
import { ContextSectionsService } from '../../context/sections/context-sections.service';

const logger = new Logger('PersistModel');

/** The context the run was started with, as parts; `rows` when the run owns them. A run stored before the parts existed holds one text. */
async function runContextParts(prisma: PrismaService, runId: string | null | undefined, instructions: string | null): Promise<{ rows: boolean; parts: (ContextPartContent & { id?: string })[] }> {
  const run = runId ? await prisma.semanticModelRun.findUnique({ where: { id: runId }, select: RUN_CONTEXT_SELECT }) : null;
  if (!run) return { rows: false, parts: textAsParts(instructions) };
  const context = new RunContextService(prisma);
  const row = { ...run, id: runId!, instructions };
  // A file that could not be read is a row with its reason
  const owned = await context.ownPartsOf(runId!);
  // Without rows, a part without text is nothing; the ids are those the evidence of a file names
  return owned.length > 0 ? { rows: true, parts: owned } : { rows: false, parts: await context.partsOf(row) };
}

/**
 * Store the run report on the run row, keeping fields of a stored report that
 * this version does not know (later issues add fields).
 */
export async function readStoredReport(prisma: PrismaService, runId: string): Promise<unknown> {
  const existing = await prisma.semanticModelRun.findUnique({ where: { id: runId }, select: { report: true } });
  return existing?.report ?? null;
}

/** `evidence`: gives the model what the run learned from SQL. */
export function createPersistNode(prisma: PrismaService, evidence?: Pick<EvidenceStore, 'bindRunToModel'>) {
  return async (state: AgentStateType) => {
    if (!state.semanticModel) {
      return {
        error: 'No semantic model was generated',
      };
    }

    const modelDef = (state.semanticModel as any)?.semantic_model?.[0];
    const name = state.modelName || modelDef?.name || fallbackModelName(state.sources);
    const description = modelDef?.description || '';
    const stats = computeModelStats(state.semanticModel as Record<string, unknown>);

    // The model, its spec columns (SMQ.4), one element row per dataset, field,
    // relationship and metric (SMQ.5) and the run with its report (SMQ.2) are
    // written in one transaction: either all of them are stored or none.
    // SMQ.7: relationship rows carry their proof; SMQ.8: kept metrics carry their checks, rejected ones become rejected proposals
    // SMQ.9: verify findings and repairs go to the element evidence; an open finding keeps the element needs_review
    // SCE.14: and where each element comes from, from what its call was given and the claims that match it
    const elementRows = withProvenance(withReviewFindings(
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
    ), state.semanticModel, state);
    const report: SemanticModelRunReport | null = state.runId ? buildRunReport(state) : null;
    // SMS.1, SMC.7: the context of the run becomes the model's, part by part and whole
    const { rows, parts: contextParts } = await runContextParts(prisma, state.runId, state.instructions);
    const generationContext = joinContextParts(contextParts);
    const stored = state.runId ? await readStoredReport(prisma, state.runId) : null;

    let persisted: { semanticModel: { id: string }; elements: { created: number } };
    try {
      persisted = await prisma.$transaction(async (tx) => {
        // SMQ.14, #819: a run cancelled or interrupted meanwhile stores nothing and stays so
        let givenDescription: string | null = null;
        if (state.runId) {
          const current = await tx.semanticModelRun.findUnique({ where: { id: state.runId }, select: { status: true, plan: true } });
          if (current?.status === 'cancelled' || current?.status === 'failed') throw new RunEndedError(state.runId);
          givenDescription = plannedDescription(current?.plan);
        }
        const created = await tx.semanticModel.create({
          data: {
            name,
            description: givenDescription ?? description,
            connectionId: state.sources[0].connectionId,
            databaseName: state.sources[0].databaseName ?? '',
            // With the keys the datasets name; a source whose tables all failed is kept, so they can be retried
            sources: modelSourcesOf(state.sources),
            status: 'ready',
            model: state.semanticModel as any,
            tableCount: stats.tableCount,
            fieldCount: stats.fieldCount,
            relationshipCount: stats.relationshipCount,
            metricCount: stats.metricCount,
            createdByUserId: state.userId,
            ownerUserId: state.userId,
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
        if (rows) {
          // #1340: the parts of the run are the model's from now on, with their ids, which the evidence of a file names, their sections and what is known of their files
          await tx.semanticModelContextPart.updateMany({ where: { runId: state.runId }, data: { runId: null, semanticModelId: created.id } });
        } else if (contextParts.length > 0) {
          await tx.semanticModelContextPart.createMany({
            data: contextParts.map(({ id, kind, title, text }, position) => ({ ...(id ? { id } : {}), ...toKindColumns(kind), title, text, semanticModelId: created.id, position, addedById: state.userId || null })),
          });
        }
        // Parts that were moved keep their sections
        if (contextParts.length > 0) await new ContextSectionsService(prisma).splitPending(tx, { semanticModelId: created.id });
        const written = await writeGenerationRows(tx, created.id, state.runId ?? null, elementRows);
        if (state.runId) await evidence?.bindRunToModel(tx, state.runId, created.id, state.historyReads);
        await recordModelCreated(tx, created.id, { action: 'created', actorUserId: state.userId || null, runId: state.runId });

        if (state.runId && report) {
          const ended = await endLiveRun(tx, state.runId, {
            status: 'completed',
            semanticModelId: created.id,
            completedAt: new Date(),
            report: mergeRunReport(stored, report) as any,
          });
          if (!ended) throw new RunEndedError(state.runId);
        }
        return { semanticModel: created, elements: written };
      }, BULK_TRANSACTION_OPTIONS);
    } catch (err) {
      if (err instanceof RunEndedError) {
        logger.warn(`Run ${state.runId} had already ended: no model saved`);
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
