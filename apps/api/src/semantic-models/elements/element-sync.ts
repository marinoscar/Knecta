import { Prisma } from '@prisma/client';
import { ElementKind } from './element-document';
import { planReconcile, ReconcilePlan, RenameHint } from './reconcile-elements';
import { CREATE_CHUNK_SIZE, chunked } from './element-batch';

/**
 * SMQ.5: applies the reconcile plan to `semantic_model_elements`. Called after
 * every write of a semantic model document (PATCH, review actions, benchmark
 * gold install and restore) and lazily for a model that has no rows yet.
 * Takes a Prisma client or a transaction client.
 */

export type ElementOrigin = 'declared' | 'inferred' | 'model_suggested' | 'generated' | 'imported' | 'user';

export interface ElementDb {
  semanticModelElement: Pick<
    Prisma.TransactionClient['semanticModelElement'],
    'findMany' | 'createMany' | 'deleteMany' | 'update' | 'updateMany'
  >;
}

export interface SyncOptions {
  /** Origin of rows created for new elements: `user` for a person's edit, `imported` otherwise. */
  origin: ElementOrigin;
  runId?: string | null;
  /** Mark rows whose element changed content as edited by a person (PATCH). */
  markEdits?: boolean;
  /** Rows whose element the caller renamed (#620); each keeps its row whatever else changed. */
  renames?: readonly RenameHint[];
}

export interface SyncResult {
  plan: ReconcilePlan;
  counts: { created: number; removed: number; renamed: number; reinstated: number; edited: number; joinEdited: number; formulaEdited: number };
}

export async function syncElements(
  db: ElementDb,
  semanticModelId: string,
  previous: unknown | null,
  next: unknown,
  opts: SyncOptions,
): Promise<SyncResult> {
  const rows = await db.semanticModelElement.findMany({
    where: { semanticModelId },
    select: { id: true, kind: true, key: true, inModel: true },
  });
  const plan = planReconcile({
    previous,
    next,
    rows: rows.map((r) => ({ id: r.id, kind: r.kind as ElementKind, key: r.key, inModel: r.inModel })),
    markEdits: opts.markEdits,
    renames: opts.renames,
  });
  await applyReconcilePlan(db, semanticModelId, plan, opts);
  return {
    plan,
    counts: {
      created: plan.create.length,
      removed: plan.remove.length,
      renamed: plan.rename.length,
      reinstated: plan.reinstate.length,
      edited: plan.edited.length,
      joinEdited: plan.joinEdited.length,
      formulaEdited: plan.formulaEdited.length,
    },
  };
}

/**
 * Rows for a model that has a document and no row yet (one saved before the
 * table existed): reconcile once from the document. Origin `generated` when a
 * generation run produced the model, `imported` otherwise. The caller holds
 * the lock of the model. Returns how many rows it created.
 */
export async function createFirstRows(
  tx: Pick<Prisma.TransactionClient, 'semanticModel' | 'semanticModelElement' | 'semanticModelRun'>,
  semanticModelId: string,
): Promise<number> {
  if ((await tx.semanticModelElement.count({ where: { semanticModelId } })) > 0) return 0;
  const model = await tx.semanticModel.findUnique({ where: { id: semanticModelId }, select: { model: true } });
  if (!model?.model) return 0;
  const run = await tx.semanticModelRun.findFirst({ where: { semanticModelId, status: 'completed' }, select: { id: true } });
  const { counts } = await syncElements(tx, semanticModelId, null, model.model, {
    origin: run ? 'generated' : 'imported',
    runId: run?.id ?? null,
  });
  return counts.created;
}

export async function applyReconcilePlan(
  db: ElementDb,
  semanticModelId: string,
  plan: ReconcilePlan,
  opts: SyncOptions,
): Promise<void> {
  // #533: id lists and created rows go in sets, so no statement outgrows its parameter limit
  for (const ids of chunked(plan.remove)) {
    await db.semanticModelElement.deleteMany({ where: { semanticModelId, id: { in: ids } } });
  }
  // Two steps so that swapped or chained renames never hit the unique key.
  // A rename's key is its own, so each is one write (a few per edit).
  for (const r of plan.rename) {
    await db.semanticModelElement.update({ where: { id: r.id }, data: { key: `~rename~${r.id}` } });
  }
  for (const r of plan.rename) {
    await db.semanticModelElement.update({ where: { id: r.id }, data: { key: r.to } });
  }
  for (const ids of chunked(plan.reinstate)) {
    await db.semanticModelElement.updateMany({
      where: { semanticModelId, id: { in: ids }, reviewStatus: 'rejected' },
      data: { reviewStatus: 'needs_review', decidedAt: null, decidedByUserId: null },
    });
    await db.semanticModelElement.updateMany({
      where: { semanticModelId, id: { in: ids } },
      data: { inModel: true, proposal: Prisma.DbNull },
    });
  }
  for (const ids of chunked(plan.edited)) {
    await db.semanticModelElement.updateMany({
      where: { semanticModelId, id: { in: ids } },
      data: { editedByUser: true },
    });
  }
  for (const ids of chunked(plan.joinEdited)) {
    // SMQ.13: an edited join is not proven until its proof runs again
    await db.semanticModelElement.updateMany({
      where: { semanticModelId, id: { in: ids } },
      data: { checkStatus: 'not_checked', reasonCode: null, evidence: { joinEdited: true } },
    });
  }
  for (const ids of chunked(plan.formulaEdited)) {
    // #563: an edited formula is not checked until "Check again" runs
    await db.semanticModelElement.updateMany({
      where: { semanticModelId, id: { in: ids } },
      data: { checkStatus: 'not_checked', reasonCode: null, evidence: { formulaEdited: true } },
    });
  }
  for (const part of chunked(plan.create, CREATE_CHUNK_SIZE)) {
    await db.semanticModelElement.createMany({
      data: part.map((c) => ({
        semanticModelId,
        kind: c.kind,
        key: c.key,
        origin: opts.origin,
        reviewStatus: 'needs_review' as const,
        checkStatus: 'not_checked' as const,
        evidence: {},
        inModel: true,
        runId: opts.runId ?? null,
      })),
      skipDuplicates: true,
    });
  }
}
