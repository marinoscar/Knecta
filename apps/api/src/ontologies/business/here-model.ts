/** The semantic model of an ontology as a file or a report may name it (OSL.8). */
import type { PrismaService } from '../../prisma/prisma.service';
import type { HereModel } from './data-links';

/** Whether the person may use a semantic model: the controller gives it, from `AccessService`. */
export type MaySeeSemanticModel = (semanticModelId: string) => Promise<boolean>;

export async function hereModel(
  prisma: Pick<PrismaService, 'semanticModel'>,
  semanticModelId: string | null | undefined,
  mayUse: MaySeeSemanticModel,
): Promise<HereModel | null> {
  if (!semanticModelId) return null;
  const model = await prisma.semanticModel.findUnique({ where: { id: semanticModelId }, select: { name: true, modelVersion: true } });
  if (!model) return null;
  return { id: semanticModelId, name: model.name, version: model.modelVersion, hidden: !(await mayUse(semanticModelId)) };
}
