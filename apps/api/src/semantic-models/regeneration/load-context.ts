import type { PrismaService } from '../../prisma/prisma.service';
import { inlineKnectaDocument } from '../agent/osi/knecta-extensions';
import { isRegenerationPlan, type MergeRow, type RegenerationContext } from './regeneration-types';

/** The model of a regeneration was deleted after the run was asked for. */
export class RegeneratedModelGoneError extends Error {
  constructor() {
    super('The semantic model of this run no longer exists or has no document');
    this.name = 'RegeneratedModelGoneError';
  }
}

/** What a regeneration run works on: its scope with the model and its rows; null for a run that makes a new model. */
export async function loadRegenerationContext(
  prisma: PrismaService,
  run: { semanticModelId: string | null; plan: unknown },
): Promise<RegenerationContext | null> {
  if (!isRegenerationPlan(run.plan)) return null;
  const model = run.semanticModelId
    ? await prisma.semanticModel.findUnique({ where: { id: run.semanticModelId }, select: { id: true, model: true } })
    : null;
  if (!model || !model.model) throw new RegeneratedModelGoneError();
  const rows = await prisma.semanticModelElement.findMany({
    where: { semanticModelId: model.id },
    select: { id: true, kind: true, key: true, origin: true, reviewStatus: true, editedByUser: true, inModel: true },
  });
  return {
    ...run.plan,
    semanticModelId: model.id,
    // SMQ.19: the domains stay on the base, so the merged document keeps them
    base: inlineKnectaDocument(model.model, { keepDisplayOnly: true }) as Record<string, unknown>,
    baseRows: rows as unknown as MergeRow[],
  };
}
