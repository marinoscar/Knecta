import { Prisma } from '@prisma/client';
import { ElementKind } from './element-document';
import { planReconcile, ReconcilePlan } from './reconcile-elements';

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
}

export interface SyncResult {
  plan: ReconcilePlan;
  counts: { created: number; removed: number; renamed: number; reinstated: number; edited: number; joinEdited: number };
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
    },
  };
}

export async function applyReconcilePlan(
  db: ElementDb,
  semanticModelId: string,
  plan: ReconcilePlan,
  opts: SyncOptions,
): Promise<void> {
  if (plan.remove.length) {
    await db.semanticModelElement.deleteMany({ where: { semanticModelId, id: { in: plan.remove } } });
  }
  // Two steps so that swapped or chained renames never hit the unique key.
  for (const r of plan.rename) {
    await db.semanticModelElement.update({ where: { id: r.id }, data: { key: `~rename~${r.id}` } });
  }
  for (const r of plan.rename) {
    await db.semanticModelElement.update({ where: { id: r.id }, data: { key: r.to } });
  }
  if (plan.reinstate.length) {
    await db.semanticModelElement.updateMany({
      where: { semanticModelId, id: { in: plan.reinstate }, reviewStatus: 'rejected' },
      data: { reviewStatus: 'needs_review', decidedAt: null, decidedByUserId: null },
    });
    await db.semanticModelElement.updateMany({
      where: { semanticModelId, id: { in: plan.reinstate } },
      data: { inModel: true, proposal: Prisma.DbNull },
    });
  }
  if (plan.edited.length) {
    await db.semanticModelElement.updateMany({
      where: { semanticModelId, id: { in: plan.edited } },
      data: { editedByUser: true },
    });
  }
  if (plan.joinEdited.length) {
    // SMQ.13: an edited join is not proven until its proof runs again
    await db.semanticModelElement.updateMany({
      where: { semanticModelId, id: { in: plan.joinEdited } },
      data: { checkStatus: 'not_checked', reasonCode: null, evidence: { joinEdited: true } },
    });
  }
  if (plan.create.length) {
    await db.semanticModelElement.createMany({
      data: plan.create.map((c) => ({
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
