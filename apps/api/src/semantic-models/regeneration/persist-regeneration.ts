/**
 * SMQ.16 (#324): `persist_model` for a regeneration run. Instead of creating a
 * model, it merges the run's elements into the stored one, in one
 * transaction:
 *
 * 1. Read the model and its element rows as they are now (a person may have
 *    reviewed or edited while the run worked) and merge again with
 *    `mergeRegeneration`, using the run's elements after verify and repair.
 * 2. Check the merged document (structural validator and Ossie schema). A
 *    fatal issue fails the run and changes nothing.
 * 3. Store it only if the model version is still the one read (otherwise
 *    read and merge again, at most three times), bump `modelVersion`.
 * 4. Write the element rows: the run's rows for what it produced, the new
 *    version as a proposal on accepted or edited elements, and flags
 *    (`no_longer_generated`, `column_missing`) in the evidence.
 * 5. Replace the evidence from SQL about the tables of the run (#1347).
 * 6. Complete the run with its report, including the merge counts and the
 *    ontologies the change makes out of date. No ontology is rebuilt.
 *
 * Logs and audit meta hold ids, keys, counts and reason codes only.
 */
import { Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AgentStateType } from '../agent/state';
import { withModelHistory } from '../../change-history/model-history';
import type { PrismaService } from '../../prisma/prisma.service';
import type { TableProfile } from '../agent/profile/table-profile';
import { buildRunReport, capList, mergeRunReport, MAX_REPORT_LIST, SemanticModelRunReport } from '../agent/report/run-report';
import { readStoredReport } from '../agent/nodes/persist-model';
import { endLiveRun, RunEndedError } from '../agent/run-cancellation';
import { validateAndFixModel } from '../agent/validation/structural-validator';
import { checkOssieDocument, ossieSpecColumns } from '../agent/osi/ossie-document';
import { inlineKnectaDocument } from '../agent/osi/knecta-extensions';
import { computeModelStats } from '../utils/compute-model-stats';
import { hashSemanticModel } from '../utils/semantic-model-hash';
import { buildGenerationRows, writeGenerationRows } from '../elements/generation-elements';
import { withProvenance } from '../elements/provenance';
import { withMetricOutcomes } from '../elements/metric-elements';
import { withReviewFindings } from '../elements/review-elements';
import { syncElements } from '../elements/element-sync';
import { BULK_TRANSACTION_OPTIONS } from '../elements/element-batch';
import { definitionOf, elementId, ElementKind } from '../elements/element-document';
import { TableKeys } from '../sources/dataset-source';
import { RunSource, keyRejectedDatasets, severalSources, sourceOfPair, withSourceKeys } from '../sources/run-sources';
import { ModelSource, addModelSources, readModelSources } from '../sources/source-rows';
import { MergeResult, mergeCounts, mergeRegeneration, queryColumnsKey } from './merge-regeneration';
import { MergeRow, RegenerationContext } from './regeneration-types';
import { isSemanticModelDeleting } from '../deletion/model-deletion-guard';
import type { EvidenceStore } from '../evidence/evidence-store';
import { allViewsListed } from '../evidence/collect-run-evidence';
import { evidenceTableId, profiledTables } from '../evidence/run-tables';

const logger = new Logger('PersistRegeneration');

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Live column names (lower case) of the profiled tables, by the `TableKeys` of
 * the two documents of a merge; a failed profile is unknown.
 */
export function liveColumnsOf(profiles: TableProfile[], current: unknown, generated: unknown): Record<string, string[] | null> {
  const keys = new TableKeys([current, generated].flatMap((doc) => definitionOf(doc)?.datasets ?? []));
  const out: Record<string, string[] | null> = {};
  for (const p of profiles) {
    out[p.queryDataset ? queryColumnsKey(p.queryDataset) : keys.ofName(p.table, p)] = p.status === 'failed' || p.columns.length === 0 ? null : p.columns.map((c) => c.name.toLowerCase());
  }
  return out;
}

/**
 * The run's partial document with the versions verify and repair left in the
 * merged document, for the elements the run produced (`owned`). Pure.
 */
export function overlayRunVersions(partial: unknown, merged: unknown, owned: Set<string>): Obj {
  const out = JSON.parse(JSON.stringify(partial ?? { semantic_model: [{}] })) as Obj;
  const p = definitionOf(out);
  const m = definitionOf(merged);
  if (!p || !m) return out;
  const mDatasets = new Map<string, Obj>((Array.isArray(m.datasets) ? m.datasets : []).filter(isObj).map((d: Obj) => [d.name, d]));
  for (const [i, ds] of (Array.isArray(p.datasets) ? p.datasets : []).entries()) {
    const md = mDatasets.get(ds?.name);
    if (!isObj(ds) || !md) continue;
    if (owned.has(elementId('dataset', ds.name))) {
      const { fields: _f, metrics: _m, ...own } = md;
      p.datasets[i] = { ...JSON.parse(JSON.stringify(own)), fields: ds.fields, ...(ds.metrics !== undefined ? { metrics: ds.metrics } : {}) };
    }
    const target = p.datasets[i];
    target.fields = (Array.isArray(target.fields) ? target.fields : []).map((f: Obj) => {
      if (!isObj(f) || !owned.has(elementId('field', `${ds.name}.${f.name}`))) return f;
      const mf = (Array.isArray(md.fields) ? md.fields : []).find((x: Obj) => isObj(x) && x.name === f.name);
      return mf ? JSON.parse(JSON.stringify(mf)) : f;
    });
  }
  for (const [key, kind] of [['relationships', 'relationship'], ['metrics', 'metric']] as const) {
    const mine = Array.isArray(p[key]) ? p[key] : [];
    const theirs = new Map<string, Obj>((Array.isArray(m[key]) ? m[key] : []).filter(isObj).map((x: Obj) => [x.name, x]));
    p[key] = mine.map((x: Obj) => (isObj(x) && owned.has(elementId(kind, x.name)) && theirs.has(x.name) ? JSON.parse(JSON.stringify(theirs.get(x.name))) : x));
  }
  return out;
}

class StaleModelError extends Error {}
class MergeInvalidError extends Error {
  constructor(readonly fatal: string[]) {
    super('The merged semantic model is not valid');
  }
}

/**
 * The sources the run read that the model lacks, stored with the document
 * (#644). The generated datasets name their keys, so a source that has another
 * key by now, or a key that is taken, stops the merge.
 */
async function addRunSources(tx: Prisma.TransactionClient, modelId: string, state: AgentStateType): Promise<{ before: ModelSource[]; added: RunSource[] }> {
  const before = await readModelSources(tx, modelId);
  const read = state.sources.filter((s) => state.tables.some((t) => t.sourceKey === s.key));
  const added = read.filter((s) => !sourceOfPair(s, before));
  const changed = read.some((s) => {
    const same = sourceOfPair(s, before);
    return same ? severalSources(state.sources) && same.key !== s.key : before.some((b) => b.key === s.key);
  });
  // Read as a model of one source: its datasets name none
  const nowSeveral = !severalSources(state.sources) && (before.length > 1 || (before.length === 1 && added.length > 0));
  if (changed || nowSeveral) {
    throw new MergeInvalidError(['The connections of the model changed while the run worked; run it again']);
  }
  await addModelSources(tx, modelId, added);
  if (before.length === 1 && added.length > 0) await keyRejectedDatasets(tx, modelId, before);
  return { before, added };
}

/** At most this many keys per list in the report's `regeneration` block. */
const MAX_KEYS = MAX_REPORT_LIST;

export interface OutOfDateOntology {
  id: string;
  name: string;
}

/** The `regeneration` block of the run report: scope, merge counts and keys, out-of-date ontologies. */
export function regenerationReport(ctx: RegenerationContext, merge: MergeResult, modelVersion: number, ontologies: OutOfDateOntology[]) {
  const keys = (ids: string[]) => capList(ids, MAX_KEYS, 'elements');
  return {
    semanticModelId: ctx.semanticModelId,
    scope: ctx.scope,
    datasets: ctx.datasets,
    tables: ctx.tables,
    includeMetrics: ctx.includeMetrics,
    baseModelVersion: ctx.baseModelVersion,
    modelVersion,
    merge: mergeCounts(merge),
    items: {
      added: keys(merge.added),
      replaced: keys(merge.replaced),
      unchanged: keys(merge.unchanged),
      proposals: keys(merge.proposals.map((p) => elementId(p.kind, p.key))),
      keptRejected: keys(merge.keptRejected),
      noLongerGenerated: keys(merge.noLongerGenerated),
      columnMissing: keys(merge.columnMissing.map((k) => elementId('field', k))),
      notRegenerated: keys(merge.notRegenerated.map((k) => elementId('dataset', k))),
    },
    renamed: merge.renamed,
    // All of them, for every reader: `runs/report-ontologies.ts` leaves out what a reader does not reach
    outOfDateOntologies: ontologies,
  };
}

/**
 * `onMerged` is called after the merge is committed; it must not throw. The
 * node takes the evidence store, which puts what the run learned from SQL in
 * the place of what it read again; absent, nothing was collected.
 */
export function createRegenerationPersistNode(prisma: PrismaService, onMerged?: (semanticModelId: string) => void) {
  return async (state: AgentStateType, evidence?: Pick<EvidenceStore, 'mergeRunIntoModel'>) => {
    const ctx = state.regeneration!;
    const modelId = ctx.semanticModelId;
    const runId = state.runId;
    if (!state.semanticModel) return { error: 'No semantic model was generated' };

    const run = await prisma.semanticModelRun.findUnique({ where: { id: runId }, select: { status: true } });
    if (run?.status === 'cancelled' || run?.status === 'failed') {
      logger.warn(`Run ${runId} had already ended; model ${modelId} left unchanged`);
      return { semanticModelId: modelId };
    }

    const generated = overlayRunVersions(state.regenerationGenerated, state.semanticModel, new Set(state.regenerationOwned ?? []));
    const stored = await readStoredReport(prisma, runId);

    for (let attempt = 1; ; attempt++) {
      try {
        const out = await prisma.$transaction(async (tx) => withModelHistory(tx, modelId, { action: 'regenerated', actorUserId: state.userId || null, runId, regenerationScope: ctx.scope, guard: 'at_start' }, async () => {
          const model = await tx.semanticModel.findUnique({ where: { id: modelId }, select: { model: true, modelVersion: true } });
          if (!model || !model.model) throw new MergeInvalidError(['The semantic model no longer exists or has no document']);
          const rows = await tx.semanticModelElement.findMany({
            where: { semanticModelId: modelId },
            select: { id: true, kind: true, key: true, origin: true, reviewStatus: true, editedByUser: true, inModel: true, evidence: true },
          });
          const sourcesAdded = await addRunSources(tx, modelId, state);
          // SMQ.19: the domains stay on the document that is merged and stored again
          let current = inlineKnectaDocument(model.model, { keepDisplayOnly: true });
          if (severalSources(state.sources)) current = withSourceKeys(current, sourcesAdded.before);
          const merge = mergeRegeneration({
            current,
            rows: rows as unknown as MergeRow[],
            generated,
            scope: { datasets: ctx.datasets, includeMetrics: ctx.includeMetrics },
            liveColumns: liveColumnsOf(state.tableProfiles ?? [], current, generated),
          });

          const copy = JSON.parse(JSON.stringify(merge.document));
          const validation = validateAndFixModel(copy);
          if (!validation.isValid) throw new MergeInvalidError(validation.fatalIssues);
          const checked = checkOssieDocument(copy);
          if (!checked.schema.valid) {
            throw new MergeInvalidError(checked.schema.problems.slice(0, 20).map((p) => `Ossie schema: ${p.pointer} ${p.message}`));
          }
          const document = checked.document;

          const bumped = await tx.semanticModel.updateMany({
            where: { id: modelId, modelVersion: model.modelVersion },
            data: {
              model: document as Prisma.InputJsonValue,
              modelVersion: { increment: 1 },
              status: 'ready',
              ...computeModelStats(document as Record<string, unknown>),
              ...ossieSpecColumns(checked),
            },
          });
          if (bumped.count === 0) throw new StaleModelError();

          // Element rows of what the run produced, with their checks and findings
          const rowOf = new Map(rows.map((r) => [elementId(r.kind as ElementKind, r.key), r]));
          const owned = new Set(merge.owned);
          const ownRejectedProposals = new Set([
            ...(state.relationshipOutcomes ?? []).filter((o) => !o.inModel).map((o) => elementId('relationship', o.key)),
            ...(ctx.includeMetrics ? (state.metricOutcomes ?? []).filter((o) => !o.kept).map((o) => elementId('metric', o.name)) : []),
          ]);
          const generationRows = withReviewFindings(
            withMetricOutcomes(
              buildGenerationRows(document, state.relationshipCandidates ?? [], state.relationshipOutcomes ?? []),
              ctx.includeMetrics ? state.metricOutcomes ?? [] : [],
            ),
            state.verifyFindings ?? [],
            state.repairs ?? null,
          ).filter((r) => {
            const id = elementId(r.kind, r.key);
            if (owned.has(id)) return true;
            // A relationship or metric this run proposed and its checks rejected: a new rejected proposal
            return r.inModel === false && ownRejectedProposals.has(id) && !rowOf.has(id);
          });
          await writeGenerationRows(tx, modelId, runId, withProvenance(generationRows, document, state));

          const flag = async (id: string, status: string, extra: Prisma.SemanticModelElementUpdateInput = {}) => {
            const row = rowOf.get(id);
            if (!row) return;
            const evidence = isObj(row.evidence) ? row.evidence : {};
            await tx.semanticModelElement.update({
              where: { id: row.id },
              data: { ...extra, evidence: { ...evidence, regeneration: { status, runId } } as Prisma.InputJsonValue },
            });
          };
          // #563: a regenerated metric carries its check, for when a person applies it
          const checkOf = (p: { kind: string; key: string }) => {
            const o = p.kind === 'metric' ? (state.metricOutcomes ?? []).find((x) => x.kept && x.name === p.key) : undefined;
            return o ? { check: { checkStatus: o.checkStatus, reasonCode: o.reasonCode ?? null, evidence: o.evidence } } : {};
          };
          for (const p of merge.proposals) {
            await flag(elementId(p.kind, p.key), 'proposal', {
              proposal: { ...p, ...checkOf(p), source: 'regeneration', runId } as unknown as Prisma.InputJsonValue,
            });
          }
          // A kept element the run produced unchanged has no open proposal from an earlier run
          const proposed = new Set(merge.proposals.map((p) => elementId(p.kind, p.key)));
          const settled = merge.keptProtected.filter((id) => !proposed.has(id)).map((id) => rowOf.get(id)?.id).filter((id): id is string => !!id);
          if (settled.length > 0) {
            await tx.semanticModelElement.updateMany({
              where: { semanticModelId: modelId, id: { in: settled }, inModel: true },
              data: { proposal: Prisma.DbNull },
            });
          }
          for (const id of merge.noLongerGenerated) await flag(id, 'no_longer_generated');
          for (const key of merge.columnMissing) {
            const row = rowOf.get(elementId('field', key));
            const isProtected = !!row && (row.reviewStatus === 'accepted' || row.editedByUser);
            await flag(elementId('field', key), 'column_missing', {
              checkStatus: 'failed',
              reasonCode: 'column_missing',
              ...(isProtected ? {} : { reviewStatus: 'needs_review' }),
            });
          }
          // Anything else the document gained gets a row
          await syncElements(tx, modelId, model.model, document, { origin: 'generated', runId });
          await evidence?.mergeRunIntoModel(tx, runId, modelId, new Set(profiledTables(state).map(evidenceTableId)), allViewsListed(state.evidence), state.historyReads);

          const ontologies = await tx.ontology.findMany({
            where: { semanticModelId: modelId },
            select: { id: true, name: true, sourceModelHash: true },
          });
          const hash = hashSemanticModel(document);
          const outOfDate = ontologies
            .filter((o) => !!o.sourceModelHash && o.sourceModelHash !== hash)
            .map((o) => ({ id: o.id, name: o.name }));

          const modelVersion = model.modelVersion + 1;
          const report = finalReport(state, merge, modelVersion, outOfDate);
          const ended = await endLiveRun(tx, runId, {
            status: 'completed',
            semanticModelId: modelId,
            completedAt: new Date(),
            report: mergeRunReport(stored, report) as any,
          });
          // Cancelled or interrupted meanwhile: the merge rolls back
          if (!ended) throw new RunEndedError(runId);
          if (state.userId) {
            await tx.auditEvent.create({
              data: {
                actorUserId: state.userId,
                action: 'semantic_models:run:merge',
                targetType: 'semantic_model',
                targetId: modelId,
                meta: {
                  runId,
                  scope: ctx.scope,
                  datasets: ctx.datasets.length,
                  tables: ctx.tables.length,
                  modelVersion,
                  ...(sourcesAdded.added.length > 0
                    ? { sourcesAdded: sourcesAdded.added.map(({ connectionId, databaseName }) => ({ connectionId, databaseName })) }
                    : {}),
                  ...mergeCounts(merge),
                  outOfDateOntologyIds: outOfDate.map((o) => o.id),
                } as Prisma.InputJsonValue,
              },
            });
          }
          return { merge, modelVersion, outOfDate: outOfDate.length };
        }), BULK_TRANSACTION_OPTIONS);
        logger.log(
          `Run ${runId} merged into model ${modelId} (version ${out.modelVersion}): ${JSON.stringify(mergeCounts(out.merge))}, ${out.outOfDate} ontologies out of date`,
        );
        onMerged?.(modelId);
        return { semanticModelId: modelId };
      } catch (err) {
        // A model is deleted only when it has no live run: this one had ended
        if (err instanceof RunEndedError || isSemanticModelDeleting(err) || err instanceof NotFoundException) {
          logger.warn(`Run ${runId} had already ended; model ${modelId} left unchanged`);
          return { semanticModelId: modelId };
        }
        if (err instanceof StaleModelError && attempt < 3) {
          logger.warn(`Model ${modelId} changed while run ${runId} merged; merging again (attempt ${attempt + 1})`);
          continue;
        }
        if (err instanceof MergeInvalidError || err instanceof StaleModelError) {
          const fatal = err instanceof MergeInvalidError ? err.fatal : ['The semantic model kept changing while the run merged; try again'];
          const report = buildRunReport({ ...state, validation: { fatal, warnings: [], autoFixes: [] } } as AgentStateType, { failed: true });
          await endLiveRun(prisma, runId, {
            status: 'failed',
            errorMessage: 'The regenerated elements could not be merged into the model; the model was not changed',
            completedAt: new Date(),
            report: mergeRunReport(stored, report) as any,
          });
          logger.warn(`Run ${runId} not merged into model ${modelId}: ${fatal.length} fatal issue(s)`);
          return { semanticModelId: null, error: 'The regenerated elements could not be merged into the model' };
        }
        throw err;
      }
    }
  };
}

function finalReport(state: AgentStateType, merge: MergeResult, modelVersion: number, outOfDate: OutOfDateOntology[]) {
  const base: SemanticModelRunReport = buildRunReport(state);
  const owned = merge.owned;
  const report: SemanticModelRunReport & { regeneration: ReturnType<typeof regenerationReport> } = {
    ...base,
    relationships: { ...base.relationships, kept: owned.filter((id) => id.startsWith('relationship:')).length },
    metrics: { ...base.metrics, kept: owned.filter((id) => id.startsWith('metric:')).length },
    regeneration: regenerationReport(state.regeneration!, merge, modelVersion, outOfDate),
  };
  if (report.outcome === 'completed' && (merge.columnMissing.length > 0 || merge.notRegenerated.length > 0)) {
    report.outcome = 'completed_with_warnings';
  }
  return report;
}
