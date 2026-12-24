import type { PrismaService } from '../../prisma/prisma.service';
import type { ModelSource } from '../../semantic-models/sources/source-rows';
import type { JoinPathResolverService } from '../join-paths/join-path-resolver.service';
import { AnswerSources } from './answer-sources';

/**
 * The connections of an answer, for a model with several (#649): its stored
 * document, the review state of its relationships and metrics, and the source
 * keys of the graph. Null with one source, and nothing is read.
 */
export async function loadAnswerSources(
  prisma: Pick<PrismaService, 'semanticModel' | 'semanticModelElement'>,
  joinPathResolver: Pick<JoinPathResolverService, 'getTopology'>,
  input: { ontologyId: string; semanticModelId: string; sources: readonly ModelSource[] },
): Promise<AnswerSources | null> {
  if (input.sources.length < 2) return null;
  const [stored, elements, topology] = await Promise.all([
    prisma.semanticModel.findUniqueOrThrow({ where: { id: input.semanticModelId }, select: { model: true } }),
    prisma.semanticModelElement.findMany({
      where: { semanticModelId: input.semanticModelId, kind: { in: ['relationship', 'metric'] } },
      select: { kind: true, key: true, reviewStatus: true, checkStatus: true, reasonCode: true, inModel: true, decidedAt: true },
    }),
    joinPathResolver.getTopology(input.ontologyId),
  ]);
  return new AnswerSources({ sources: input.sources, model: stored.model, elements, graphSourceKeys: topology.sourceKeys });
}
